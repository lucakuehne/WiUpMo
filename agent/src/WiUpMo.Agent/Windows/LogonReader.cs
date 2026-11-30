using System.Diagnostics.Eventing.Reader;
using System.Globalization;
using System.Security.Principal;
using Microsoft.Extensions.Logging;
using WiUpMo.Agent.Contracts;

namespace WiUpMo.Agent.Windows;

/// <summary>Was ein Lesevorgang ergab, und bis wohin gelesen ist.</summary>
public sealed record LogonBatch(IReadOnlyList<LogonEntry> Logons, DateTimeOffset ReadUntil, bool More);

/// <summary>
/// Liest Anmeldungen aus dem Sicherheitsprotokoll: Ereignis 4624, nur die
/// Anmeldetypen 2 (Konsole), 10 (Remotedesktop) und 11 (Konsole mit
/// zwischengespeicherten Anmeldedaten). Entsperren (Typ 7) zaehlt bewusst
/// nicht — es kaeme mehrmals am Tag und sagt nichts Neues.
///
/// Uebrig bleibt nur, was ueber den Anmeldebildschirm kam
/// (<c>LogonProcessName</c> = <c>User32</c>), von einem echten Konto: lokale
/// und Domaenenkonten (<c>S-1-5-21-…</c>) sowie Entra-ID-Konten
/// (<c>S-1-12-1-…</c>). Damit fallen die Typ-2-Anmeldungen von Window Manager
/// (<c>DWM-n</c>) und Font Driver Host (<c>UMFD-n</c>) weg, ebenso "Ausfuehren
/// als" (<c>seclogo</c>).
///
/// Ein Administrator mit Benutzerkontensteuerung erzeugt je Anmeldung zwei
/// Ereignisse — eines fuer das eingeschraenkte, eines fuer das volle Token,
/// in derselben Sekunde. Gezaehlt wird davon eines.
/// </summary>
public sealed class LogonReader(ILogger<LogonReader> logger)
{
    private const string Log = "Security";

    /// <summary>Lesen kann auf einem Server mit grossem Protokoll dauern; haengen darf es nicht.</summary>
    private static readonly TimeSpan Limit = TimeSpan.FromMinutes(2);

    /// <summary>Zwei Ereignisse desselben Kontos und derselben Art innerhalb davon sind eine Anmeldung.</summary>
    private static readonly TimeSpan SameLogon = TimeSpan.FromSeconds(10);

    private static readonly EventLogPropertySelector Fields = new(
    [
        "Event/EventData/Data[@Name='TargetUserSid']",
        "Event/EventData/Data[@Name='TargetUserName']",
        "Event/EventData/Data[@Name='TargetDomainName']",
        "Event/EventData/Data[@Name='LogonType']",
        "Event/EventData/Data[@Name='LogonProcessName']",
    ]);

    private readonly Dictionary<(string Sid, string Kind), DateTimeOffset> _lastKept = [];
    private bool _warned;

    /// <summary>
    /// Die Anmeldungen nach <paramref name="since"/>, aelteste zuerst, hoechstens
    /// <paramref name="max"/>. Null, wenn das Protokoll nicht lesbar war — das
    /// wird einmal je Start des Agents gewarnt, nicht bei jedem Versuch.
    /// </summary>
    public LogonBatch? ReadSince(DateTimeOffset since, int max)
    {
        try
        {
            LogonBatch batch = HangGuard.EventLog.Run(
                () => ReadNow(since, max), Limit, "Das Lesen der Anmeldungen");
            _warned = false;
            return batch;
        }
        catch (Exception ex) when (ex is EventLogException or UnauthorizedAccessException or WindowsUpdateException)
        {
            if (!_warned)
            {
                _warned = true;
                logger.LogWarning("Anmeldungen nicht lesbar: {Fehler}", ex.Message);
            }

            return null;
        }
    }

    private LogonBatch ReadNow(DateTimeOffset since, int max)
    {
        // Auf die Millisekunde gekuerzt; was dadurch doppelt kommt, faellt unten weg.
        string after = since.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
        string query =
            $"*[System[EventID=4624 and TimeCreated[@SystemTime>='{after}']]] and " +
            "*[EventData[Data[@Name='LogonType']='2' or Data[@Name='LogonType']='10' or Data[@Name='LogonType']='11']]";

        var logons = new List<LogonEntry>();
        DateTimeOffset readUntil = since;

        using var reader = new EventLogReader(new EventLogQuery(Log, PathType.LogName, query));
        for (EventRecord? record = reader.ReadEvent(); record is not null; record = reader.ReadEvent())
        {
            using (record)
            {
                if (record.TimeCreated is not { } created)
                {
                    continue;
                }

                DateTimeOffset at = new DateTimeOffset(created).ToUniversalTime();
                if (at <= since)
                {
                    continue;
                }

                if (logons.Count >= max)
                {
                    // Es gibt mehr; weiter geht es beim naechsten Mal ab dem letzten gezaehlten.
                    return new LogonBatch(logons, readUntil, More: true);
                }

                readUntil = at;
                if (ToEntry((EventLogRecord)record, at) is { } entry)
                {
                    logons.Add(entry);
                }
            }
        }

        return new LogonBatch(logons, readUntil, More: false);
    }

    private LogonEntry? ToEntry(EventLogRecord record, DateTimeOffset at)
    {
        IList<object> values = record.GetPropertyValues(Fields);

        string? sid = values[0] switch
        {
            SecurityIdentifier identifier => identifier.Value,
            string text => text,
            _ => null,
        };
        string? name = values[1] as string;
        string? domain = values[2] as string;
        string? process = (values[4] as string)?.Trim();

        if (sid is null || string.IsNullOrWhiteSpace(name) || !IsPersonalAccount(sid)
            || !string.Equals(process, "User32", StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        string? kind = Convert.ToUInt32(values[3], CultureInfo.InvariantCulture) switch
        {
            2 => LogonKind.Console,
            10 => LogonKind.Remote,
            11 => LogonKind.Cached,
            _ => null,
        };
        if (kind is null)
        {
            return null;
        }

        if (_lastKept.TryGetValue((sid, kind), out DateTimeOffset previous) && at - previous < SameLogon)
        {
            return null;
        }

        _lastKept[(sid, kind)] = at;

        string user = string.IsNullOrWhiteSpace(domain) ? name.Trim() : $@"{domain.Trim()}\{name.Trim()}";
        return new LogonEntry
        {
            At = at,
            User = Limits.Truncate(user, Limits.LogonUser),
            Sid = Limits.Truncate(sid, Limits.Sid),
            Kind = kind,
        };
    }

    /// <summary>Lokale und Domaenenkonten, Entra ID — keine Dienst- und virtuellen Konten.</summary>
    private static bool IsPersonalAccount(string sid) =>
        sid.StartsWith("S-1-5-21-", StringComparison.OrdinalIgnoreCase)
        || sid.StartsWith("S-1-12-1-", StringComparison.OrdinalIgnoreCase);
}
