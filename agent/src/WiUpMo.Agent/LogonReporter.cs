using System.Globalization;
using WiUpMo.Agent.Contracts;
using WiUpMo.Agent.Storage;
using WiUpMo.Agent.Windows;

namespace WiUpMo.Agent;

/// <summary>
/// Entscheidet, wann Anmeldungen mit einem Snapshot hinausgehen.
///
/// Gelesen wird beim Start des Agents und danach alle 15 Minuten, jeweils ab
/// der zuletzt gelesenen Anmeldung — die Stelle steht in der Warteschlange und
/// ueberdauert Neustarts. Beim ersten Mal reicht der Blick 90 Tage zurueck,
/// soweit das Protokoll so weit reicht. Kommen mehr als
/// <see cref="Limits.Logons"/> zusammen, geht der Rest mit den naechsten
/// Durchlaeufen.
///
/// Doppelt Gemeldetes, etwa nach einer Neuinstallation ohne Datenverzeichnis,
/// verwirft das Backend.
/// </summary>
public sealed class LogonReporter(LogonReader reader, SnapshotQueue queue)
{
    /// <summary>
    /// Ab 0.11.1 ein neuer Schluessel: 0.11.0 zaehlte auch das Entsperren, das
    /// Backend hat dessen Anmeldungen verworfen. Mit dem neuen Schluessel liest
    /// der Agent noch einmal von vorn und baut den Verlauf neu auf.
    /// </summary>
    private const string ReadUntilKey = "session_logons_read_until";

    private static readonly TimeSpan ReadEvery = TimeSpan.FromMinutes(15);
    private static readonly TimeSpan FirstLookBack = TimeSpan.FromDays(90);

    private DateTimeOffset _readAt = DateTimeOffset.MinValue;

    /// <summary>Neue Anmeldungen fuer diesen Snapshot; null, wenn nichts dazukam oder nichts faellig ist.</summary>
    public IReadOnlyList<LogonEntry>? ReadIfDue(DateTimeOffset now)
    {
        if (now - _readAt < ReadEvery)
        {
            return null;
        }

        _readAt = now;

        DateTimeOffset since = DateTimeOffset.TryParse(
            queue.GetMeta(ReadUntilKey), CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out DateTimeOffset parsed)
            ? parsed
            : now - FirstLookBack;

        LogonBatch? batch = reader.ReadSince(since, Limits.Logons);
        if (batch is null)
        {
            return null;
        }

        if (batch.ReadUntil > since)
        {
            queue.SetMeta(ReadUntilKey, batch.ReadUntil.ToString("O", CultureInfo.InvariantCulture));
        }

        if (batch.More)
        {
            // Der Rest gleich mit dem naechsten Durchlauf, nicht erst in 15 Minuten.
            _readAt = DateTimeOffset.MinValue;
        }

        return batch.Logons.Count > 0 ? batch.Logons : null;
    }
}
