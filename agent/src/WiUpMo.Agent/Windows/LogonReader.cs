using System.Diagnostics.Eventing.Reader;
using System.Globalization;
using System.Security.Principal;
using System.Xml.Linq;
using Microsoft.Extensions.Logging;
using WiUpMo.Agent.Contracts;

namespace WiUpMo.Agent.Windows;

/// <summary>Was ein Lesevorgang ergab, und bis wohin gelesen ist.</summary>
public sealed record LogonBatch(IReadOnlyList<LogonEntry> Logons, DateTimeOffset ReadUntil, bool More);

/// <summary>
/// Liest, wer sich am Geraet angemeldet hat — eine Zeile je neuer Sitzung.
///
/// Massgeblich ist Ereignis 21 der Sitzungsverwaltung
/// (<c>TerminalServices-LocalSessionManager/Operational</c>, "Sitzungsanmeldung
/// erfolgreich"): Es kommt genau einmal, wenn jemand eine Sitzung beginnt, an
/// der Konsole oder per Remotedesktop. Entsperren und das Wiederverbinden einer
/// getrennten Sitzung erzeugen es nicht.
///
/// Ereignis 4624 im Sicherheitsprotokoll allein taugt dafuer nicht: Windows
/// schreibt es mit Anmeldetyp 2 oder 11 auch beim Entsperren, etwa mit Windows
/// Hello — in 0.11.0 standen deshalb Dutzende "Anmeldungen" am Tag. Aus dem
/// 4624 kurz vor der Sitzungsanmeldung kommen nur noch SID und Art: Konsole
/// (Typ 2), Konsole mit zwischengespeicherten Anmeldedaten (Typ 11) oder
/// Remotedesktop (Typ 10), ueber den Anmeldebildschirm (<c>User32</c>), von
/// einem echten Konto — lokal, Domaene (<c>S-1-5-21-…</c>) oder Entra ID
/// (<c>S-1-12-1-…</c>). Eine Sitzung ohne passendes 4624 faellt weg.
/// </summary>
public sealed class LogonReader(ILogger<LogonReader> logger)
{
    private const string SessionLog = "Microsoft-Windows-TerminalServices-LocalSessionManager/Operational";
    private const string SecurityLog = "Security";

    /// <summary>Lesen kann auf einem Server mit grossem Protokoll dauern; haengen darf es nicht.</summary>
    private static readonly TimeSpan Limit = TimeSpan.FromMinutes(2);

    /// <summary>
    /// So weit vor der Sitzungsanmeldung darf das 4624 liegen. Dazwischen laedt
    /// Windows das Profil; beim ersten Anmelden eines Kontos dauert das.
    /// </summary>
    private static readonly TimeSpan CredentialsBefore = TimeSpan.FromMinutes(5);

    /// <summary>Spielraum, falls beide Ereignisse in derselben Sekunde mit vertauschter Reihenfolge stehen.</summary>
    private static readonly TimeSpan CredentialsAfter = TimeSpan.FromSeconds(10);

    private static readonly EventLogPropertySelector LogonFields = new(
    [
        "Event/EventData/Data[@Name='TargetUserSid']",
        "Event/EventData/Data[@Name='TargetUserName']",
        "Event/EventData/Data[@Name='TargetDomainName']",
        "Event/EventData/Data[@Name='LogonType']",
        "Event/EventData/Data[@Name='LogonProcessName']",
    ]);

    private bool _warned;

    /// <summary>
    /// Die Anmeldungen nach <paramref name="since"/>, aelteste zuerst, hoechstens
    /// <paramref name="max"/>. Null, wenn ein Protokoll nicht lesbar war — das
    /// wird einmal gewarnt, nicht bei jedem Versuch.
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

    private static LogonBatch ReadNow(DateTimeOffset since, int max)
    {
        List<(DateTimeOffset At, string User)> sessions = ReadSessionLogons(since);
        if (sessions.Count == 0)
        {
            return new LogonBatch([], since, More: false);
        }

        List<Credentials> credentials = ReadCredentials(sessions[0].At - CredentialsBefore);

        var logons = new List<LogonEntry>();
        DateTimeOffset readUntil = since;
        foreach ((DateTimeOffset at, string user) in sessions)
        {
            if (logons.Count >= max)
            {
                // Es gibt mehr; weiter geht es beim naechsten Mal ab der letzten gezaehlten.
                return new LogonBatch(logons, readUntil, More: true);
            }

            readUntil = at;

            // Das juengste passende 4624 vor der Sitzung: Bei einem Administrator
            // stehen zwei in derselben Sekunde, beide mit derselben SID und Art.
            Credentials? match = credentials.LastOrDefault(c =>
                string.Equals(c.User, user, StringComparison.OrdinalIgnoreCase)
                && c.At >= at - CredentialsBefore
                && c.At <= at + CredentialsAfter);
            if (match is null)
            {
                continue;
            }

            logons.Add(new LogonEntry
            {
                At = at,
                User = Limits.Truncate(match.User, Limits.LogonUser),
                Sid = Limits.Truncate(match.Sid, Limits.Sid),
                Kind = match.Kind,
            });
        }

        return new LogonBatch(logons, readUntil, More: false);
    }

    /// <summary>Ereignis 21 nach <paramref name="since"/>, aelteste zuerst: Zeitpunkt und Konto.</summary>
    private static List<(DateTimeOffset At, string User)> ReadSessionLogons(DateTimeOffset since)
    {
        string query = $"*[System[EventID=21 and TimeCreated[@SystemTime>='{XPathTime(since)}']]]";
        var sessions = new List<(DateTimeOffset, string)>();

        using var reader = new EventLogReader(new EventLogQuery(SessionLog, PathType.LogName, query));
        for (EventRecord? record = reader.ReadEvent(); record is not null; record = reader.ReadEvent())
        {
            using (record)
            {
                if (record.TimeCreated is not { } created)
                {
                    continue;
                }

                // Auf die Millisekunde gekuerzt abgefragt; was dadurch doppelt kommt, faellt hier weg.
                DateTimeOffset at = new DateTimeOffset(created).ToUniversalTime();
                if (at <= since)
                {
                    continue;
                }

                // Die Angaben stehen unter UserData in einem eigenen Namensraum;
                // ueber den lokalen Namen gelesen, ist der egal.
                string? user = XDocument.Parse(record.ToXml())
                    .Descendants()
                    .FirstOrDefault(element => element.Name.LocalName == "User")
                    ?.Value.Trim();
                if (!string.IsNullOrEmpty(user))
                {
                    sessions.Add((at, user));
                }
            }
        }

        return sessions;
    }

    private sealed record Credentials(DateTimeOffset At, string User, string Sid, string Kind);

    /// <summary>Ereignis 4624 nach <paramref name="since"/> mit Anmeldetyp 2, 10 oder 11, aelteste zuerst.</summary>
    private static List<Credentials> ReadCredentials(DateTimeOffset since)
    {
        string query =
            $"*[System[EventID=4624 and TimeCreated[@SystemTime>='{XPathTime(since)}']]] and " +
            "*[EventData[Data[@Name='LogonType']='2' or Data[@Name='LogonType']='10' or Data[@Name='LogonType']='11']]";
        var credentials = new List<Credentials>();

        using var reader = new EventLogReader(new EventLogQuery(SecurityLog, PathType.LogName, query));
        for (EventRecord? record = reader.ReadEvent(); record is not null; record = reader.ReadEvent())
        {
            using (record)
            {
                if (record.TimeCreated is { } created
                    && ToCredentials((EventLogRecord)record, new DateTimeOffset(created).ToUniversalTime()) is { } entry)
                {
                    credentials.Add(entry);
                }
            }
        }

        return credentials;
    }

    private static Credentials? ToCredentials(EventLogRecord record, DateTimeOffset at)
    {
        IList<object> values = record.GetPropertyValues(LogonFields);

        string? sid = values[0] switch
        {
            SecurityIdentifier identifier => identifier.Value,
            string text => text,
            _ => null,
        };
        string? name = (values[1] as string)?.Trim();
        string? domain = (values[2] as string)?.Trim();
        string? process = (values[4] as string)?.Trim();

        if (sid is null || string.IsNullOrEmpty(name) || !IsPersonalAccount(sid)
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

        string user = string.IsNullOrEmpty(domain) ? name : $@"{domain}\{name}";
        return new Credentials(at, user, sid, kind);
    }

    /// <summary>Lokale und Domaenenkonten, Entra ID — keine Dienst- und virtuellen Konten.</summary>
    private static bool IsPersonalAccount(string sid) =>
        sid.StartsWith("S-1-5-21-", StringComparison.OrdinalIgnoreCase)
        || sid.StartsWith("S-1-12-1-", StringComparison.OrdinalIgnoreCase);

    /// <summary>Fuer die Abfrage, auf die Millisekunde gekuerzt.</summary>
    private static string XPathTime(DateTimeOffset value) =>
        value.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
}
