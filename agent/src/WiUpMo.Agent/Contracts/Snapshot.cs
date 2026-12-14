using System.Text.Json;
using System.Text.Json.Serialization;

namespace WiUpMo.Agent.Contracts;

/// <summary>
/// Gegenstuecke zu den DTOs des Backends. Die Feldnamen muessen zum
/// OpenAPI-Vertrag unter <c>shared/openapi.json</c> passen; die Serialisierung
/// laeuft mit camelCase-Benennung.
/// </summary>
public sealed class HostInfo
{
    public required string Hostname { get; init; }
    public string? OsName { get; init; }
    public string? OsVersion { get; init; }
    public string? OsBuild { get; init; }

    /// <summary>
    /// Bleibt in Phase 1 leer. Die Zuordnung zum AD-Computerkonto stellt der
    /// AD-Abgleich des Backends her (Phase 3); der Agent muesste dafuer sonst
    /// selbst gegen einen Domaenencontroller sprechen, was den Offline-Fall
    /// unnoetig verkompliziert.
    /// </summary>
    public string? AdObjectGuid { get; init; }

    /// <summary>
    /// Zuletzt angemeldetes Konto, etwa <c>DOMAENE\benutzer</c>. Ein Backend vor
    /// 0.7.1 wuerde das Feld ablehnen; es geht deshalb nur mit, wenn es gesetzt
    /// ist, und das Backend kennt es, bevor ein Agent es schickt.
    /// </summary>
    public string? LastLogonUser { get; init; }

    public string? LastLogonDisplayName { get; init; }

    /// <summary>Letzter Neustart, UTC. Wie die beiden Felder davor erst mit dem Backend zu Agent 0.8.0 bekannt.</summary>
    public DateTimeOffset? LastBootAt { get; init; }
}

/// <summary>
/// Entspricht dem PostgreSQL-Enumtyp <c>update_source</c>. Die Werte gehen in
/// snake_case ueber die Leitung — deshalb der eigene Konverter.
/// </summary>
[JsonConverter(typeof(UpdateSourceKindConverter))]
public enum UpdateSourceKind
{
    Wsus,
    MicrosoftUpdate,
    Intune,

    /// <summary>WSUS konfiguriert, Windows greift trotzdem aufs Internet zu.</summary>
    DualScan,

    /// <summary>
    /// Nicht bestimmbar. Eigener Zustand, weil ein Geraet waehrend einer
    /// WSUS-Migration zeitweise gar keine Quelle hat — ohne diesen Wert saehe
    /// das in der Auswertung wie perfekte Compliance aus.
    /// </summary>
    Unknown,
}

public sealed class UpdateSourceKindConverter()
    : JsonStringEnumConverter<UpdateSourceKind>(JsonNamingPolicy.SnakeCaseLower, allowIntegerValues: false);

public sealed class UpdateSourceInfo
{
    public required UpdateSourceKind Source { get; init; }
    public string? WsusServerUrl { get; init; }
    public bool? UseWuServer { get; init; }
    public string[]? RegisteredServices { get; init; }
    public bool? MdmEnrolled { get; init; }
}

public sealed class AvailableUpdate
{
    public required string UpdateId { get; init; }
    public int? RevisionNumber { get; init; }
    public string? KbArticle { get; init; }
    public required string Title { get; init; }
    public string? Severity { get; init; }
    public string[]? Categories { get; init; }
    public bool? IsSecurity { get; init; }
    public string? MsrcNumber { get; init; }

    /// <summary>Als Zeichenkette, weil die Spalte im Backend <c>bigint</c> ist.</summary>
    public string? SizeBytes { get; init; }

    public string? SupportUrl { get; init; }
    public bool? RebootRequired { get; init; }
}

/// <summary>
/// <c>IUpdateHistoryEntry.Operation</c>. Das Backend erwartet die Werte in
/// Kleinschreibung, deshalb der Konverter mit camelCase-Benennung.
/// </summary>
[JsonConverter(typeof(HistoryOperationConverter))]
public enum HistoryOperation
{
    Installation,
    Uninstallation,
    Other,
}

public sealed class HistoryOperationConverter()
    : JsonStringEnumConverter<HistoryOperation>(JsonNamingPolicy.CamelCase, allowIntegerValues: false);

public sealed class HistoryEntry
{
    public string? UpdateId { get; init; }
    public int? RevisionNumber { get; init; }
    public string? KbArticle { get; init; }
    public required string Title { get; init; }
    public required HistoryOperation Operation { get; init; }
    public required int ResultCode { get; init; }

    /// <summary>
    /// Der Name steht ausgeschrieben da, weil die camelCase-Regel aus
    /// <c>HResult</c> sonst <c>hResult</c> macht — das Backend erwartet
    /// <c>hresult</c> und wuerde mit <c>forbidNonWhitelisted</c> den ganzen
    /// Snapshot ablehnen.
    /// </summary>
    [JsonPropertyName("hresult")]
    public required int HResult { get; init; }
    public required DateTimeOffset OccurredAt { get; init; }
    public string? SupportUrl { get; init; }
}

/// <summary>
/// Zustand des Agents selbst, nicht des Windows-Updates.
///
/// Damit laesst sich vom Backend aus beantworten, warum ein Geraet nicht
/// vorankommt — bisher stand die Antwort ausschliesslich in einer Protokolldatei
/// auf dem Rechner. Bewusst wenige, strukturierte Felder statt Freitext: Sie
/// beantworten die Fragen, die tatsaechlich gestellt werden.
/// </summary>
public sealed class AgentDiagnostics
{
    /// <summary>Wartende Snapshots. Wachsend heisst: kommt nicht durch.</summary>
    public required int QueuedSnapshots { get; init; }

    /// <summary>Zustand eines laufenden Selbst-Updates, sonst <c>null</c>.</summary>
    public string? SelfUpdateState { get; init; }

    public string? SelfUpdateTarget { get; init; }
    public DateTimeOffset? SelfUpdateStartedAt { get; init; }

    /// <summary>
    /// Ob der geplante Task registriert ist. Fehlt er, kann sich der Agent nicht
    /// selbst aktualisieren — und das faellt sonst erst auf, wenn ein Auftrag
    /// ewig auf "zugestellt" steht.
    /// </summary>
    public required bool UpdaterTaskRegistered { get; init; }

    /// <summary>
    /// Ob der Task eingeschaltet ist, wann er zuletzt lief und mit welchem
    /// Ergebnis (0 = erfolgreich). Ab 0.8.0; ein aelteres Backend kennt die
    /// Felder nicht — das Backend zu 0.8.0 wird vor den Agents ausgerollt.
    /// </summary>
    public bool? UpdaterTaskEnabled { get; init; }

    public DateTimeOffset? UpdaterLastRunAt { get; init; }

    public int? UpdaterLastResult { get; init; }

    /// <summary>Die letzte Warnung oder Fehlermeldung des Agents, gekuerzt.</summary>
    public string? LastError { get; init; }

    public DateTimeOffset? LastErrorAt { get; init; }

    /// <summary>
    /// Die juengsten Protokolleintraege ab Stufe Warnung.
    ///
    /// Nicht das vollstaendige Protokoll: Das sind Megabyte je Geraet und Tag,
    /// und der Erkenntniswert steckt fast vollstaendig in den Warnungen und
    /// Fehlern. Es ist auch keine Zeitreihe — jeder Check-in liefert die
    /// aktuellen, aeltere werden ueberschrieben. Wer mehr braucht, findet es im
    /// Protokoll auf dem Geraet.
    /// </summary>
    public IReadOnlyList<AgentLogEntry>? RecentLogs { get; init; }
}

public sealed class AgentLogEntry
{
    public required DateTimeOffset At { get; init; }

    /// <summary><c>warning</c> oder <c>error</c>.</summary>
    public required string Level { get; init; }

    public required string Message { get; init; }
}

/// <summary>Art einer Anmeldung, wie es das Backend erwartet.</summary>
public static class LogonKind
{
    /// <summary>Am Geraet selbst (Anmeldetyp 2).</summary>
    public const string Console = "console";

    /// <summary>Per Remotedesktop (Anmeldetyp 10).</summary>
    public const string Remote = "remote";

    /// <summary>
    /// Am Geraet, mit zwischengespeicherten Anmeldedaten (Anmeldetyp 11) —
    /// ohne Verbindung zu einem Domaenencontroller, etwa unterwegs.
    /// </summary>
    public const string Cached = "cached";
}

/// <summary>Eine Anmeldung am Geraet, aus dem Sicherheitsprotokoll (Ereignis 4624).</summary>
public sealed class LogonEntry
{
    public required DateTimeOffset At { get; init; }

    /// <summary>Konto mit Domaene, etwa <c>CONTOSO\lena</c> oder <c>AzureAD\LenaMuster</c>.</summary>
    public required string User { get; init; }

    public required string Sid { get; init; }

    /// <summary>Ein Wert aus <see cref="LogonKind"/>.</summary>
    public required string Kind { get; init; }
}

/// <summary>Eine Sitzung mit angemeldetem Benutzer, wie sie <c>query user</c> zeigt.</summary>
public sealed class SessionEntry
{
    public required int SessionId { get; init; }

    /// <summary>Konto mit Domaene.</summary>
    public required string User { get; init; }

    /// <summary>Aus dem Anmeldetoken; null, wenn es sich nicht lesen liess.</summary>
    public string? Sid { get; init; }

    /// <summary>
    /// <see cref="LogonKind.Console"/> oder <see cref="LogonKind.Remote"/>;
    /// null bei einer getrennten Sitzung, die keiner Verbindung mehr gehoert.
    /// </summary>
    public string? Kind { get; init; }

    /// <summary><c>active</c> oder <c>disconnected</c>.</summary>
    public required string State { get; init; }

    /// <summary>Bildschirm gesperrt; null, wenn Windows es nicht sagt.</summary>
    public bool? Locked { get; init; }

    public DateTimeOffset? LogonAt { get; init; }

    /// <summary>Letzte Eingabe — daraus der Leerlauf; null, wenn Windows sie nicht fuehrt.</summary>
    public DateTimeOffset? LastInputAt { get; init; }
}

/// <summary>Woher ein ausstehender Neustart kommt, wie es das Backend erwartet.</summary>
public static class PendingRebootSource
{
    /// <summary>Windows Update verlangt ihn — nach einer Installation, auch ueber WiUpMo.</summary>
    public const string WindowsUpdate = "windowsUpdate";

    /// <summary>
    /// Der Wartungsstack (CBS) hat ihn vorgemerkt: Windows-Updates, aber auch
    /// Windows-Features, optionale Komponenten, Sprachpakete und DISM.
    /// </summary>
    public const string ComponentServicing = "componentServicing";
}

public sealed class Snapshot
{
    public required Guid SnapshotId { get; init; }
    public required DateTimeOffset CollectedAt { get; init; }
    public required string AgentVersion { get; init; }
    public required HostInfo Host { get; init; }
    public required UpdateSourceInfo UpdateSource { get; init; }

    /// <summary>Gesetzt, sobald <see cref="PendingRebootSources"/> etwas enthaelt.</summary>
    public required bool PendingReboot { get; init; }

    /// <summary>
    /// Wer den Neustart verlangt, Werte aus <see cref="PendingRebootSource"/>;
    /// leer, wenn keiner aussteht. Ab 0.11.0 — ein Backend davor wiese den
    /// Snapshot ab. Nicht <c>required</c>, aus demselben Grund wie
    /// <see cref="AvailableUpdates"/>.
    /// </summary>
    public IReadOnlyList<string>? PendingRebootSources { get; init; }

    /// <summary>
    /// Die vollstaendige Liste der offenen Updates. Null, wenn Windows Update
    /// nicht lesbar war: Der Check-in geht trotzdem hinaus, damit das Geraet
    /// samt Stoerung sichtbar bleibt, und das Backend laesst die Update-Zustaende
    /// unberuehrt. Ab 0.9.3; ein Backend vor 0.9.2 wiese den Snapshot ab.
    ///
    /// Nicht <c>required</c>: Null wird beim Schreiben weggelassen
    /// (<see cref="AgentJson"/>), und ein Pflichtfeld, das fehlt, liess den
    /// Snapshot beim Lesen aus der Warteschlange durchfallen — in 0.9.2 wurde
    /// genau dieser Snapshot deshalb nie verschickt.
    /// </summary>
    public IReadOnlyList<AvailableUpdate>? AvailableUpdates { get; init; }

    public required IReadOnlyList<HistoryEntry> History { get; init; }

    /// <summary>
    /// Die installierten Updates, nur fuer den Katalog: Typ und Einstufung
    /// dessen, was die Historie ohne beides meldet. Null, solange sich seit
    /// dem letzten Mitsenden nichts geaendert hat.
    /// </summary>
    public IReadOnlyList<AvailableUpdate>? InstalledUpdates { get; init; }

    /// <summary>
    /// Optional — ein aelteres Backend kennt das Feld nicht und wiese den
    /// gesamten Snapshot ab, wenn es immer mitginge. Der Agent laesst es
    /// deshalb weg, solange es leer ist.
    /// </summary>
    public AgentDiagnostics? Diagnostics { get; init; }

    /// <summary>
    /// Hardware des Geraets; nur wenn sich etwas geaendert hat oder einmal am
    /// Tag, sonst weggelassen. Ab 0.10.0 — ein Backend davor wiese den Snapshot
    /// mit dem Feld ab.
    /// </summary>
    public HardwareInfo? Hardware { get; init; }

    /// <summary>
    /// Anmeldungen seit den zuletzt gemeldeten, aelteste zuerst; weggelassen,
    /// wenn keine dazukamen. Ab 0.11.0, ab 0.11.1 ohne Entsperren.
    /// </summary>
    public IReadOnlyList<LogonEntry>? Logons { get; init; }

    /// <summary>
    /// Wer gerade angemeldet ist, mit jedem Snapshot — leer, wenn niemand.
    /// Null, wenn sich die Sitzungen nicht lesen liessen. Ab 0.11.1.
    /// </summary>
    public IReadOnlyList<SessionEntry>? Sessions { get; init; }
}

public sealed class BatchCheckinRequest
{
    public required IReadOnlyList<Snapshot> Snapshots { get; init; }
}

public sealed class EnrollRequest
{
    public required string EnrollmentToken { get; init; }
    public required HostInfo Host { get; init; }
    public required string AgentVersion { get; init; }
}

public sealed class EnrollResponse
{
    public string DeviceId { get; init; } = string.Empty;
    public string DeviceSecret { get; init; } = string.Empty;
    public string Token { get; init; } = string.Empty;
}

public sealed class SnapshotResult
{
    public string SnapshotId { get; init; } = string.Empty;
    public string Outcome { get; init; } = string.Empty;
    public string? Error { get; init; }
}

/// <summary>Auftrag zum Selbst-Update, den das Backend der Check-in-Antwort beilegt.</summary>
public sealed class AgentUpdateJob
{
    public string JobId { get; init; } = string.Empty;
    public string TargetVersion { get; init; } = string.Empty;

    /// <summary>SHA-256 der erwarteten Datei, hexadezimal.</summary>
    public string Sha256 { get; init; } = string.Empty;

    /// <summary>Relativ zur Basisadresse, z. B. <c>/api/agent/v1/binary/0.2.0</c>.</summary>
    public string DownloadPath { get; init; } = string.Empty;
}

/// <summary>
/// Installationsauftrag, den das Backend der Check-in-Antwort beilegt — erst ab
/// <c>notBefore</c>, also faellig, sobald er hier ankommt.
/// </summary>
public sealed class InstallRequest
{
    public string JobId { get; init; } = string.Empty;

    /// <summary>
    /// WU-Update-IDs, im Backend gegen die zuletzt gemeldete Verfuegbar-Liste
    /// aufgeloest. Der Agent sucht vor dem Installieren erneut und nimmt nur,
    /// was Windows dann noch anbietet.
    /// </summary>
    public List<string> UpdateIds { get; init; } = [];
}

/// <summary>
/// Neustart-Auftrag, den das Backend der Check-in-Antwort beilegt — samt den
/// Regeln, nach denen der Benutzer verschieben darf. Geht mit, bis der Neustart
/// eingeleitet ist; fehlt er, ist er weggefallen.
/// </summary>
public sealed class RestartRequest
{
    public string JobId { get; init; } = string.Empty;

    /// <summary>Grund fuer die Meldung beim Benutzer; null fuer den Standardtext.</summary>
    public string? Reason { get; init; }

    public List<int> DeferralMinutes { get; init; } = [];

    /// <summary>„Bis morgen um … Uhr" als weitere Wahl; null blendet sie aus.</summary>
    public int? NextMorningHour { get; init; }

    public int MaxDeferrals { get; init; }

    /// <summary>Spaetestens so viele Stunden nach der ersten Meldung.</summary>
    public int DeadlineHours { get; init; } = 24;

    public int CountdownMinutes { get; init; } = 10;

    /// <summary>
    /// Text der Meldung mit Platzhaltern, aus den Einstellungen. Null bei einem
    /// Backend bis 0.9.0 — dann der Grund und <see cref="Message"/>.
    /// </summary>
    public string? PromptText { get; init; }

    /// <summary>Bis 0.9.0: Zusatztext der IT unter dem Grund.</summary>
    public string? Message { get; init; }

    /// <summary>
    /// Ab 0.11.2: BitLocker vor dem Neustart fuer einen Neustart aussetzen — nur beim
    /// Neustart nach einer Installation. Fehlt bei aelteren Backends: dann nicht.
    /// </summary>
    public bool SuspendBitLocker { get; init; }
}

public sealed class RestartResultRequest
{
    public required string JobId { get; init; }

    /// <summary><c>notified</c>, <c>deferred</c>, <c>restarting</c>, <c>failed</c> oder <c>info</c> (nur ein Eintrag im Verlauf, ab 0.11.2).</summary>
    public required string State { get; init; }

    public DateTimeOffset? At { get; init; }
    public DateTimeOffset? DeadlineAt { get; init; }
    public DateTimeOffset? DeferredUntil { get; init; }
    public int? Deferrals { get; init; }
    public string? User { get; init; }
    public string? Note { get; init; }
    public string? Error { get; init; }
}

public sealed class CheckinResponse
{
    public List<SnapshotResult> Results { get; init; } = [];

    /// <summary><c>null</c>, wenn kein Auftrag offen ist.</summary>
    public AgentUpdateJob? AgentUpdate { get; init; }

    /// <summary>
    /// Faelliger Installationsauftrag, sonst <c>null</c>. Ein Backend vor
    /// Schritt 1 der Installationsauftraege kennt das Feld nicht.
    /// </summary>
    public InstallRequest? InstallRequest { get; init; }

    /// <summary>
    /// Offener Neustart-Auftrag, sonst <c>null</c>. Ein Backend vor den
    /// Neustarts kennt das Feld nicht; der Agent haelt dann nichts fest.
    /// </summary>
    public RestartRequest? RestartRequest { get; init; }

    /// <summary>
    /// Der zentral eingestellte Abstand bis zum naechsten Durchlauf, in
    /// Minuten. <c>null</c> bei einem Backend, das das Feld noch nicht kennt —
    /// dann gilt weiter die oertliche Einstellung.
    /// </summary>
    public int? CheckIntervalMinutes { get; init; }

    /// <summary>
    /// Abstand der Online-Suche nach Updates, in Minuten (Backend ab dem Stand
    /// zu Agent 0.10.1). <c>null</c> bei einem aelteren Backend.
    /// </summary>
    public int? SearchIntervalMinutes { get; init; }
}

/// <summary>Ergebnis eines Updates aus einem Installationsauftrag.</summary>
public sealed class InstallUpdateResult
{
    public required string UpdateId { get; init; }

    /// <summary>
    /// <c>false</c>: Die Suche vor dem Installieren fand das Update nicht —
    /// inzwischen installiert, zurueckgezogen oder am WSUS nicht freigegeben.
    /// </summary>
    public required bool Offered { get; init; }

    /// <summary><c>OperationResultCode</c>, 0 bis 5. Fehlt bei nicht angebotenen.</summary>
    public int? ResultCode { get; init; }

    /// <summary>Ausgeschrieben aus demselben Grund wie bei <see cref="HistoryEntry.HResult"/>.</summary>
    [JsonPropertyName("hresult")]
    public int? HResult { get; init; }

    public bool? RebootRequired { get; init; }
}

public sealed class InstallResultRequest
{
    public required string JobId { get; init; }

    /// <summary><c>running</c> beim Start, am Ende <c>done</c> oder <c>failed</c>.</summary>
    public required string State { get; init; }

    public IReadOnlyList<InstallUpdateResult>? Results { get; init; }
    public string? Error { get; init; }
}

public sealed class UpdateResultRequest
{
    public required string JobId { get; init; }

    /// <summary><c>installing</c>, <c>done</c> oder <c>failed</c>.</summary>
    public required string State { get; init; }

    public string? AgentVersion { get; init; }
    public string? Error { get; init; }
}
