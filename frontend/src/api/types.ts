/**
 * Gegenstuecke zu den Backend-DTOs. Sie werden von Hand gepflegt statt aus
 * `shared/openapi.json` erzeugt — bei diesem Umfang ist ein Generator mehr
 * Werkzeugkette als Nutzen. Aendert sich der Vertrag, faellt es hier beim
 * Uebersetzen auf.
 */

export type DeviceStatus = 'active' | 'archived';

export type UpdateSource = 'wsus' | 'microsoft_update' | 'intune' | 'dual_scan' | 'unknown';

export type UpdateState = 'available' | 'installed' | 'failed' | 'hidden' | 'superseded';

export type UpdateEventType = 'appeared' | 'installed' | 'failed' | 'disappeared' | 'hidden';

export interface AuthStatus {
  setupRequired: boolean;
  authenticated: boolean;
  username: string | null;
  provider: string;
}

export interface SessionUser {
  id: string;
  username: string;
}

export interface DeviceListItem {
  id: string;
  hostname: string;
  adOu: string | null;
  osName: string | null;
  osVersion: string | null;
  osBuild: string | null;
  status: DeviceStatus;
  agentVersion: string | null;
  enrolledAt: string | null;
  lastSeenAt: string | null;
  /** Zuletzt angemeldetes Konto, etwa DOMAENE\benutzer — nur von Agents ab 0.7.1. */
  lastLogonUser: string | null;
  lastLogonDisplayName: string | null;
  /** Letzter Neustart — nur von Agents ab 0.8.0. */
  lastBootAt: string | null;
  updateSource: UpdateSource | null;
  pendingReboot: boolean;
  /** Wer den Neustart verlangt; null bei Agents vor 0.11.0. */
  pendingRebootSources: PendingRebootSource[] | null;
  openUpdates: number;
  openSecurityUpdates: number;

  /** Offener Update-Auftrag, sonst null. */
  updateJobVersion: string | null;
  updateJobState: AgentUpdateJobState | null;
  patchAgeDays: number | null;
}

/** Ein Knoten der OU-Navigation. Der Baum entsteht im Browser aus den DNs. */
export interface DeviceOu {
  dn: string;
  devices: number;
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

export interface DeviceUpdate {
  updateId: string;
  wuUpdateId: string;
  kbArticle: string | null;
  title: string;
  severity: string | null;
  categories: string[];
  isSecurity: boolean;
  sizeBytes: string | null;
  supportUrl: string | null;
  state: UpdateState;
  firstAvailableAt: string | null;
  installedAt: string | null;
  resultCode: number | null;
  hresult: number | null;
  rebootRequired: boolean;
  lastReportedAt: string;
  /** Eingespielt, wartet auf den Neustart (`0x80242014`). Wird angeboten, ist aber nicht installierbar. */
  awaitingReboot: boolean;
  /** Vor dem letzten Neustart eingespielt und danach weiter angeboten: Der Neustart schliesst es nicht ab. */
  notCompletedByReboot: boolean;
  /** Bisherige Installationsversuche, neueste zuerst — nur bei offenen Updates. */
  attempts: InstallAttempt[];
}

export interface InstallAttempt {
  occurredAt: string;
  succeeded: boolean;
  /** Nur eingespielt, Abschluss beim Neustart (`0x80242014`); zählt zu `succeeded`. */
  staged: boolean;
  resultCode: number | null;
  hresult: number | null;
}

export interface DeviceCheckin {
  id: string;
  collectedAt: string;
  reportedAt: string;
  agentVersion: string | null;
  updateSource: UpdateSource;
  wsusServerUrl: string | null;
  pendingReboot: boolean;
  /** Wer den Neustart verlangt; null bei Agents vor 0.11.0. */
  pendingRebootSources: PendingRebootSource[] | null;
}

/**
 * Woher ein ausstehender Neustart kommt: von Windows Update selbst oder vom
 * Wartungsstack (CBS), den auch Features, Sprachpakete und DISM setzen. Ein
 * neuerer Agent darf weitere Werte schicken.
 */
export type PendingRebootSource = 'windowsUpdate' | 'componentServicing' | (string & {});

/** Wie sich jemand angemeldet hat; ein neuerer Agent darf weitere Werte schicken. */
export type LogonKind = 'console' | 'remote' | 'cached' | (string & {});

/** Ein Konto, das sich am Gerät angemeldet hat, mit seinem Verlauf. */
export interface DeviceLogonUser {
  user: string;
  sid: string;
  lastLogonAt: string;
  lastKind: LogonKind;
  /** Alle aufbewahrten Anmeldungen. */
  logons: number;
  /** Die jüngsten, neueste zuerst, höchstens 200. */
  history: { at: string; kind: LogonKind }[];
}

export interface AgentLogEntry {
  at: string;
  level: string;
  message: string;
}

/** Selbstauskunft des Agents aus dem letzten Check-in. */
export interface AgentDiagnostics {
  queuedSnapshots: number;
  selfUpdateState: string | null;
  selfUpdateTarget: string | null;
  selfUpdateStartedAt: string | null;
  updaterTaskRegistered: boolean;
  /** Ab Agent 0.8.0. */
  updaterTaskEnabled?: boolean | null;
  updaterLastRunAt?: string | null;
  updaterLastResult?: number | null;
  lastError: string | null;
  lastErrorAt: string | null;

  /** Die jüngsten Warnungen und Fehler, älteste zuerst. */
  recentLogs: AgentLogEntry[] | null;
}

export interface DeviceDetail {
  id: string;
  hostname: string;
  adDn: string | null;
  adOu: string | null;
  adObjectGuid: string | null;
  osName: string | null;
  osVersion: string | null;
  osBuild: string | null;
  status: DeviceStatus;
  agentVersion: string | null;
  enrolledAt: string | null;
  lastSeenAt: string | null;
  archivedAt: string | null;
  archivedReason: string | null;
  lastLogonUser: string | null;
  lastLogonDisplayName: string | null;
  lastBootAt: string | null;
  agentDiagnostics: AgentDiagnostics | null;
  /** Hardware laut Agent (ab 0.10.0); `null`, solange keine gemeldet wurde. */
  hardware: HardwareInfo | null;
  /** Wann der Agent sie zuletzt geschickt hat — bei Änderung und einmal am Tag. */
  hardwareReportedAt: string | null;
  /** Wer beim letzten Check-in angemeldet war (Agent ab 0.11.1); leer heisst niemand, null noch nie gemeldet. */
  sessions: DeviceSession[] | null;
  sessionsReportedAt: string | null;
  /** Wann das Gerät zuletzt Update-Daten geliefert, also erfolgreich gesucht hat. */
  lastUpdateScanAt: string | null;
  updates: DeviceUpdate[];
  checkins: DeviceCheckin[];
}

/** Eine Sitzung mit angemeldetem Benutzer, wie `query user` sie zeigt. */
export interface DeviceSession {
  sessionId: number;
  user: string;
  sid?: string;
  /** Konsole oder Remotedesktop; fehlt bei einer getrennten Sitzung ohne Verbindung. */
  kind?: LogonKind;
  state: 'active' | 'disconnected' | (string & {});
  /** Bildschirm gesperrt; fehlt, wenn Windows es nicht sagt. */
  locked?: boolean;
  logonAt?: string;
  /** Letzte Eingabe — daraus der Leerlauf; an der Konsole meist nicht geführt. */
  lastInputAt?: string;
}

/** Hardware eines Geräts. Alles optional: Was sich nicht lesen liess, fehlt. */
export interface HardwareInfo {
  manufacturer?: string;
  /** Modellbezeichnung laut Hersteller, bei Lenovo die Maschinentyp-Nummer. */
  model?: string;
  /** Produktfamilie, bei Lenovo der lesbare Name. */
  family?: string;
  sku?: string;
  serialNumber?: string;
  chassis?: 'notebook' | 'desktop' | 'tablet' | 'server' | 'virtual' | 'other';
  firmware?: 'uefi' | 'bios';
  biosVendor?: string;
  biosVersion?: string;
  biosDate?: string;
  processor?: {
    name?: string;
    cores?: number;
    logicalProcessors?: number;
    maxClockMhz?: number;
    count?: number;
  };
  memoryBytes?: number;
  memoryModules?: Array<{
    slot?: string;
    type?: string;
    capacityBytes?: number;
    speedMhz?: number;
    manufacturer?: string;
    partNumber?: string;
  }>;
  disks?: Array<{ model?: string; sizeBytes?: number; mediaType?: 'ssd' | 'hdd' | 'scm' | 'unknown'; busType?: string }>;
  volumes?: Array<{
    drive?: string;
    label?: string;
    fileSystem?: string;
    sizeBytes?: number;
    freeBytes?: number;
    bitLocker?: 'on' | 'off' | 'suspended' | 'encrypting' | 'decrypting';
  }>;
  tpm?: { present?: boolean; version?: string; enabled?: boolean; activated?: boolean; manufacturer?: string };
  secureBoot?: boolean;
  graphics?: Array<{ name?: string; driverVersion?: string }>;
  networkAdapters?: Array<{
    name?: string;
    connection?: string;
    macAddress?: string;
    kind?: 'wifi' | 'ethernet' | 'bluetooth' | 'mobile' | 'other';
    connected?: boolean;
    speedBitsPerSecond?: number;
  }>;
  monitors?: Array<{ manufacturer?: string; name?: string; serialNumber?: string; year?: number; internal?: boolean }>;
  battery?: {
    name?: string;
    manufacturer?: string;
    designCapacityMwh?: number;
    fullChargeCapacityMwh?: number;
    cycleCount?: number;
  };
}

export interface TimelineEntry {
  id: string;
  eventType: UpdateEventType;
  occurredAt: string;
  reportedAt: string;
  kbArticle: string | null;
  title: string;
  isSecurity: boolean;
  details: Record<string, unknown> | null;
}

export interface Timeline {
  items: TimelineEntry[];
  total: number;
}

export interface UpdateListItem {
  id: string;
  wuUpdateId: string;
  kbArticle: string | null;
  title: string;
  severity: string | null;
  categories: string[];
  classification: UpdateClassification;
  isSecurity: boolean;
  msrcNumber: string | null;
  sizeBytes: string | null;
  supportUrl: string | null;
  firstSeenAt: string | null;
  affectedDevices: number;
  installedDevices: number;
  failedDevices: number;
}

export interface UpdateDevice {
  deviceId: string;
  hostname: string;
  adOu: string | null;
  state: UpdateState;
  firstAvailableAt: string | null;
  installedAt: string | null;
  hresult: number | null;
  /** Eingespielt, wartet aber auf den Neustart. */
  awaitingReboot: boolean;
  /** Vor dem letzten Neustart eingespielt und danach weiter angeboten. */
  notCompletedByReboot: boolean;
  lastSeenAt: string | null;
}

export interface UpdateDevices {
  items: UpdateDevice[];
  unaffected: number;
}

export type AgentUpdateJobState = 'pending' | 'delivered' | 'installing' | 'done' | 'failed';

export interface AgentRelease {
  id: string;
  version: string;
  sha256: string;
  sizeBytes: string;
  releasedAt: string;
  isCurrent: boolean;
  notes: string | null;
  devices: number;
}

export interface AgentUpdateJobView {
  id: string;
  /** Das Ausrollen, mit dem der Auftrag angelegt wurde. */
  rolloutId: string;
  deviceId: string;
  hostname: string;
  targetVersion: string;
  state: AgentUpdateJobState;
  createdAt: string;
  completedAt: string | null;
  error: string | null;
}

export interface CreateUpdateJobsResult {
  /** Null, wenn kein Gerät einen Auftrag bekam. */
  rolloutId: string | null;
  created: number;
  skipped: number;
  targetVersion: string;
}

export interface AgentVersionCount {
  version: string | null;
  devices: number;
  isCurrent: boolean;
}

/** Ein Tag der Agent-Abdeckung; die drei Zahlen ergeben zusammen den Bestand. */
export interface AgentTrendPoint {
  date: string;
  withoutAgent: number;
  activeAgents: number;
  silentAgents: number;
}

/** Ein Tag und eine Version; ein Tag hat so viele Einträge, wie Versionen liefen. */
export interface AgentVersionTrendPoint {
  date: string;
  version: string;
  devices: number;
}

/** Ein Tag und eine Quelle, aufgebaut wie der Versionsverlauf. */
export interface UpdateSourceTrendPoint {
  date: string;
  source: UpdateSource;
  devices: number;
}

export interface Summary {
  devicesTotal: number;
  devicesActive: number;
  devicesArchived: number;
  devicesEnrolled: number;
  devicesWithoutAgent: number;
  staleAgents: number;
  devicesWithOpenSecurity: number;
  devicesCritical: number;
  devicesPendingReboot: number;
  openUpdatesTotal: number;
  openSecurityUpdatesTotal: number;
  medianPatchAgeDays: number | null;
  staleAgentDays: number;
  criticalOpenDays: number;
}

export interface TrendPoint {
  date: string;
  openUpdates: number;
  appeared: number;
  installed: number;
}

export interface UpdateSourceCount {
  source: UpdateSource;
  devices: number;
  medianPatchAgeDays: number | null;
}

export interface SourceChange {
  deviceId: string;
  hostname: string;
  previousSource: UpdateSource;
  currentSource: UpdateSource;
  changedAt: string;
}

export interface UpdateSourcesReport {
  distribution: UpdateSourceCount[];
  changes: SourceChange[];
}

export type AdSyncTrigger = 'scheduled' | 'manual';

export type AdSyncStatus = 'running' | 'success' | 'failed';

export interface AdSyncRun {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  trigger: AdSyncTrigger;
  devicesFound: number;
  devicesCreated: number;
  devicesArchived: number;
  status: AdSyncStatus;
  error: string | null;
}

export interface AdSyncResult {
  id: string;
  status: AdSyncStatus;
  devicesFound: number;
  devicesCreated: number;
  devicesArchived: number;
  devicesReactivated: number;
  error: string | null;
}

export interface AdProbeResult {
  ok: boolean;
  message: string;
  dnsHostName: string | null;
  defaultNamingContext: string | null;
  namingContexts: string[];
  domainDnsName: string | null;
  domainNetbiosName: string | null;
  matchedComputers: number | null;
  effectiveFilter: string;
}

export interface OrganizationalUnit {
  dn: string;
  name: string;
  depth: number;
}

export interface AdSettingsView {
  url: string;
  baseDn: string;
  searchBases: string[];
  effectiveSearchBases: string[];
  caCertificate: string;
  bindDn: string;
  /** Das Passwort selbst wird nie ausgeliefert. */
  bindPasswordSet: boolean;
  filterMode: 'guided' | 'custom';
  excludeDisabled: boolean;
  excludeServers: boolean;
  filter: string;
  effectiveFilter: string;
  pageSize: number;
  intervalMinutes: number;
  startupDelaySeconds: number;
  tlsRejectUnauthorized: boolean;
  timeoutSeconds: number;
  configured: boolean;
}

export interface ThresholdSettings {
  staleAgentDays: number;
  criticalOpenDays: number;
  pendingRebootDays: number;
}

export interface RetentionSettings {
  eventDays: number;
  checkinDays: number;
}

export interface InstallSettings {
  /** Tage nach dem Zeitpunkt, bis ein nicht abgeholter Installationsauftrag verfällt. */
  expiryDays: number;
  /** Vorgabe der Streuung im Installationsdialog, in Minuten. */
  spreadMinutes: number;
}

/** Wie ein angeforderter Neustart beim Benutzer abläuft. */
export interface RestartSettings {
  /** Wahlen zum Verschieben, in Minuten. */
  deferralMinutes: number[];
  /** „Bis morgen um … Uhr"; null blendet die Wahl aus. */
  nextMorningHour: number | null;
  maxDeferrals: number;
  /** Ab der ersten Meldung. */
  deadlineHours: number;
  countdownMinutes: number;
  /** Text der Meldung zwischen Überschrift und Frist, mit Platzhaltern. */
  promptText: string;
  expiryDays: number;
  /** BitLocker beim Neustart nach einer Installation für einen Neustart aussetzen (Agent ab 0.11.2). */
  suspendBitLocker: boolean;
}

/** Wie der Benutzer verschieben darf und wann spätestens neu gestartet wird. */
export type RestartRules = Pick<
  RestartSettings,
  'deferralMinutes' | 'nextMorningHour' | 'maxDeferrals' | 'deadlineHours' | 'countdownMinutes'
>;

export type RestartJobState =
  | 'pending'
  | 'delivered'
  | 'notified'
  | 'deferred'
  | 'restarting'
  | 'done'
  | 'failed'
  | 'expired'
  | 'cancelled';

/** Eine Rückmeldung des Agents im Verlauf eines Neustarts. */
export interface RestartEvent {
  at: string;
  state: string;
  user?: string;
  until?: string;
  note?: string;
}

export interface RestartJob {
  id: string;
  requestId: string;
  reason: string | null;
  /** Die Installation, nach der automatisch neu gestartet wird; null bei einer Anforderung von Hand. */
  installationId: string | null;
  deviceId: string;
  hostname: string;
  state: RestartJobState;
  createdAt: string;
  deliveredAt: string | null;
  notifiedAt: string | null;
  deadlineAt: string | null;
  deferrals: number;
  deferredUntil: string | null;
  lastUser: string | null;
  completedAt: string | null;
  error: string | null;
  events: RestartEvent[];
}

export interface RestartJobsSkipped {
  openJob: number;
  agentTooOld: number;
  server: number;
  notEligible: number;
}

/** Was in einem Zug für mehrere Geräte angefordert wurde. */
export interface RestartRequestView {
  id: string;
  reason: string | null;
  /** Die Installation, nach der automatisch neu gestartet wird; null bei einer Anforderung von Hand. */
  installationId: string | null;
  rules: Omit<RestartSettings, 'expiryDays'>;
  requestedDevices: number;
  skipped: RestartJobsSkipped | null;
  createdBy: string;
  createdAt: string;
  devices: number;
  states: Record<RestartJobState, number>;
  deferrals: number;
  lastCompletedAt: string | null;
}

export interface CreateRestartJobsResult {
  /** Null, wenn kein Gerät einen Auftrag bekam. */
  requestId: string | null;
  created: number;
  skipped: RestartJobsSkipped;
  minimumAgentVersion: string;
}

/** Klassifikation von Windows Update; das Backend leitet sie aus den Kategorien ab. */
export type UpdateClassification =
  | 'security'
  | 'critical'
  | 'definition'
  | 'rollups'
  | 'updates'
  | 'drivers'
  | 'feature-packs'
  | 'service-packs'
  | 'upgrades'
  | 'tools'
  | 'other';

export type InstallJobScope = 'types' | 'selected';

export type InstallJobState =
  | 'pending'
  | 'delivered'
  | 'running'
  | 'done'
  | 'failed'
  | 'expired'
  | 'cancelled';

/** Wie die Oberfläche den Zustand zeigt: erledigt, aber noch ohne Neustart, ist eigens. */
export type InstallJobPhase = InstallJobState | 'awaitingReboot';

export interface InstallJobUpdateResult {
  updateId: string;
  kbArticle: string | null;
  title: string | null;
  offered: boolean;
  resultCode: number | null;
  hresult: number | null;
  rebootRequired: boolean;
}

export interface InstallJob {
  id: string;
  installationId: string;
  deviceId: string;
  hostname: string;
  scope: InstallJobScope;
  selectedCount: number;
  classifications: UpdateClassification[];
  state: InstallJobState;
  /** Wie `state`, nur wartet ein erledigter Auftrag noch auf den Neustart. */
  phase: InstallJobPhase;
  /** Zuletzt angemeldet am Gerät. */
  lastLogonUser: string | null;
  lastLogonDisplayName: string | null;
  notBefore: string;
  expiresAt: string;
  createdBy: string;
  createdAt: string;
  deliveredAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  error: string | null;
  results: InstallJobUpdateResult[] | null;
  /** Ob die Installation den Neustart danach mitbestellt hat. */
  restartAfter: boolean;
  /** Was daraus wurde; null, solange keiner nötig war oder keiner bestellt ist. */
  restart: InstallJobRestart | null;
}

/** Warum nach einer Installation kein Neustart angefordert wurde. */
export type RestartSkipReason = 'server' | 'agentTooOld' | 'notEligible';

export interface InstallJobRestart {
  /** Die Anforderung des Neustarts, der die Installation abschliesst. */
  requestId: string | null;
  state: RestartJobState | null;
  skipped: RestartSkipReason | null;
}

export interface InstallPreview {
  /** Alle Typen in fester Reihenfolge, auch die ohne offenes Update. */
  classifications: { classification: UpdateClassification; updates: number; devices: number }[];
}

export interface InstallJobsSkipped {
  openJob: number;
  agentTooOld: number;
  notEligible: number;
  nothingOpen: number;
}

export interface CreateInstallJobsResult {
  /** Null, wenn kein Gerät einen Auftrag bekam. */
  installationId: string | null;
  created: number;
  skipped: InstallJobsSkipped;
  expiryDays: number;
  minimumAgentVersion: string;
}

/** Was in einem Zug für mehrere Geräte angelegt wurde. */
export interface Installation {
  id: string;
  scope: InstallJobScope;
  selectedCount: number;
  classifications: UpdateClassification[];
  notBefore: string;
  spreadMinutes: number;
  requestedDevices: number;
  /** Null bei Installationen, die vor der Gruppierung entstanden. */
  skipped: InstallJobsSkipped | null;
  createdBy: string;
  createdAt: string;
  devices: number;
  /** Wer auf den Neustart wartet, steht unter `awaitingReboot`, nicht unter `done`. */
  states: Record<InstallJobPhase, number>;
  installedUpdates: number;
  failedUpdates: number;
  rebootDevices: number;
  /** Ob danach automatisch neu gestartet wird. */
  restartAfter: boolean;
  /** BitLocker für diesen Neustart aussetzen; `null`: wie in den Einstellungen. */
  suspendBitLocker: boolean | null;
  /** Die Anforderung dieser Neustarts, sobald der erste nötig war. */
  restartRequestId: string | null;
  lastCompletedAt: string | null;
}

/** Einstufung durch Microsoft als Filter; `none` für Updates ohne. */
export type UpdateSeverityFilter = 'critical' | 'important' | 'moderate' | 'low' | 'none';

/** Zustand über alle aktiven Geräte. */
export type UpdateStateFilter = 'open' | 'failed' | 'closed';

/** Was sich der angemeldete Benutzer gemerkt hat; im Backend je Benutzername. */
/** Was in einem Zug beauftragt wurde: ein Update-Auftrag je Gerät. */
export interface AgentRollout {
  id: string;
  targetVersion: string;
  /** `outdated`: alle mit abweichender Version, `selected`: eine Auswahl, `unknown`: nachgetragen. */
  scope: 'outdated' | 'selected' | 'unknown';
  requestedDevices: number | null;
  skipped: number;
  createdBy: string | null;
  createdAt: string;
  devices: number;
  states: Record<AgentUpdateJobState | 'cancelled', number>;
  lastCompletedAt: string | null;
}

/** Gleichartige Warnungen und Fehler der Agents über alle Geräte. */
export interface AgentProblem {
  key: string;
  message: string;
  level: 'error' | 'warning';
  devices: number;
  occurrences: number;
  lastAt: string;
  /** Keine Störung, kein Handlungsbedarf — steht getrennt und zuletzt; warum, sagt `reason`. */
  offline: boolean;
  /** `offline`: weder Firmennetz noch VPN; `resolved`: eine spätere Update-Suche gelang. */
  reason: 'offline' | 'resolved' | null;
  entries: { deviceId: string; hostname: string; lastAt: string; occurrences: number; message: string }[];
}

export interface UserPreferences {
  dashboard: { rangeDays: number; interval: 'hour' | 'day' | 'week' } | null;
}

export interface UpdateClassificationCount {
  classification: UpdateClassification;
  updates: number;
}

export interface AgentSettingsView {
  /** Wird bewusst ausgeliefert — man braucht es bei jeder Agent-Installation. */
  enrollmentToken: string;

  /** Abstand zwischen zwei regulären Meldungen, in Minuten. */
  checkIntervalMinutes: number;

  /** Wie oft ein Agent online nach Updates sucht, in Minuten (ab Agent 0.10.1). */
  searchIntervalMinutes: number;
}

export interface AdGroup {
  dn: string;
  name: string;
  accountName: string | null;
}

export interface AuthSettings {
  /** Die beiden Wege sind unabhängig; mindestens einer muss offen bleiben. */
  localEnabled: boolean;
  ldapEnabled: boolean;
  userDnTemplate: string;
  /** Leer bedeutet: keine Einschränkung. */
  allowedGroups: string[];
}

export interface RetentionResult {
  eventsDeleted: number;
  checkinsDeleted: number;
  eventDays: number;
  checkinDays: number;
}

export interface SettingsView {
  agent: AgentSettingsView;
  ad: AdSettingsView;
  auth: AuthSettings;
  thresholds: ThresholdSettings;
  retention: RetentionSettings;
  install: InstallSettings;
  restart: RestartSettings;
}

export interface AdStatus {
  enabled: boolean;
  url: string;
  baseDn: string;
  bindDn: string;
  bindPasswordSet: boolean;
  filter: string;
  intervalMinutes: number;
  running: boolean;
  lastRun: AdSyncRun | null;
}

// --- Auswertungs-Baukasten ------------------------------------------------------

export type ReportFieldType = 'text' | 'number' | 'date' | 'boolean' | 'enum';
export type ReportAggregate = 'count' | 'countDistinct' | 'sum' | 'avg' | 'median' | 'p90' | 'min' | 'max' | 'shareTrue';
export type ReportBucket = 'day' | 'week' | 'month' | 'year';
export type ReportFilterOp =
  | 'eq'
  | 'neq'
  | 'in'
  | 'notIn'
  | 'contains'
  | 'notContains'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'empty'
  | 'notEmpty'
  | 'isTrue'
  | 'isFalse'
  | 'withinDays'
  | 'olderThanDays'
  | 'before'
  | 'after';
export type ReportChartType = 'bar' | 'line' | 'pie';
export type ReportSettingRef = 'staleAgentDays' | 'criticalOpenDays';
export type ReportFilterValue = string | number | boolean | string[] | { setting: ReportSettingRef } | null;

export interface ReportField {
  key: string;
  label: string;
  type: ReportFieldType;
  unit?: string;
  hint?: string;
  options?: { value: string; label: string }[];
  /** Überschrift im Auswahlfeld, etwa „Hardware“. */
  group?: string;
}

export interface ReportSource {
  key: string;
  label: string;
  description: string;
  rowLabel: string;
  fields: ReportField[];
}

export interface ReportCatalog {
  sources: ReportSource[];
  /** Je Kennzahl die passenden Feldtypen; leer bei „Anzahl“. */
  aggregateTypes: Record<ReportAggregate, ReportFieldType[]>;
  filterOps: Record<ReportFieldType, ReportFilterOp[]>;
  /** Schwellwerte aus den Einstellungen mit ihrem Wert. */
  settings: Record<ReportSettingRef, number>;
}

export interface ReportDimension {
  field: string;
  bucket?: ReportBucket;
  label?: string;
}

export interface ReportMeasure {
  aggregate: ReportAggregate;
  field?: string;
  label?: string;
}

export interface ReportFilter {
  field: string;
  op: ReportFilterOp;
  value?: ReportFilterValue;
}

export interface ReportSort {
  /** `d0` … Spalten, `m0` … Kennzahlen. */
  column: string;
  dir: 'asc' | 'desc';
}

export interface ReportDefinition {
  source: string;
  dimensions: ReportDimension[];
  measures: ReportMeasure[];
  filters: ReportFilter[];
  sort?: ReportSort[];
  limit?: number;
  chart?: { type: ReportChartType } | null;
  /** Gliederung: die ersten so vielen Spalten als aufklappbare Ebenen; 0 oder fehlend = flach. */
  hierarchy?: number;
}

export interface ReportResultColumn {
  key: string;
  field?: string;
  label: string;
  type: ReportFieldType;
  unit?: string;
  bucket?: ReportBucket;
  measure: boolean;
}

export interface ReportResult {
  columns: ReportResultColumn[];
  /** Werte in der Reihenfolge der Spalten; Aufzählungen schon als Bezeichnung. */
  rows: unknown[][];
  /** In der Einzelliste je Zeile das Gerät. */
  deviceIds: (string | null)[] | null;
  /** Bei Gliederung je Zeile die Ebene: 0 = Gesamt, Anzahl Spalten = Detailzeile. */
  levels: number[] | null;
  hierarchy: number;
  truncated: boolean;
}

export interface SavedReport {
  /** `system:…` bei vorbereiteten, sonst eine UUID. */
  id: string;
  name: string;
  description: string | null;
  definition: ReportDefinition;
  system: boolean;
  createdBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  editable: boolean;
}
