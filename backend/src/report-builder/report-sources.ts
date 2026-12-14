import { UPDATE_CLASSIFICATION_LABELS, classificationSql } from '../common/update-classification.js';

/**
 * Die Datenquellen des Auswertungs-Baukastens und ihre Felder.
 *
 * Jedes Feld traegt seinen SQL-Ausdruck selbst; eine Auswertung waehlt nur
 * Felder aus dieser Liste aus. Aus der Oberflaeche kommt so nie SQL, nur
 * Schluessel — und Werte, die als Parameter gehen.
 */

export type FieldType = 'text' | 'number' | 'date' | 'boolean' | 'enum';

export interface ReportField {
  key: string;
  label: string;
  type: FieldType;
  /** SQL-Ausdruck ueber die Aliasse der Quelle. */
  sql: string;
  /** Bei `enum`: Werte in ihrer natuerlichen Reihenfolge, mit Bezeichnung. Danach wird auch sortiert. */
  options?: Array<{ value: string; label: string }>;
  /** Einheit fuer die Anzeige, etwa „Tage“. */
  unit?: string;
  /** Kurze Erklaerung, wo die Angabe herkommt. */
  hint?: string;
  /** Ueberschrift im Auswahlfeld, etwa „Hardware“. */
  group?: string;
}

export interface ReportSource {
  key: string;
  label: string;
  description: string;
  /** Was eine Zeile ist, fuer „Anzahl“. */
  rowLabel: string;
  /** Vorgeschaltete Tabellenausdruecke (ohne `WITH`). */
  ctes: string[];
  /** `FROM … JOIN …` mit den Aliassen, die die Felder benutzen. */
  from: string;
  /** Fuer Verweise aufs Geraet in der Einzelliste. */
  deviceIdSql?: string;
  fields: ReportField[];
}

// --- Gemeinsame Bausteine ---------------------------------------------------------

/** Wie im Dashboard und in der Geraeteliste: offen ist `available`. */
const OPEN_STATES = `open_states AS (
    SELECT s.device_id,
           count(*)                              AS open_updates,
           count(*) FILTER (WHERE u.is_security) AS open_security_updates,
           min(s.first_available_at)             AS oldest_open_at,
           min(s.first_available_at) FILTER (WHERE u.is_security) AS oldest_security_open_at
      FROM device_update_states s
      JOIN updates u ON u.id = s.update_id
     WHERE s.state = 'available'
     GROUP BY s.device_id
  )`;

const LATEST_CHECKIN = `latest_checkin AS (
    SELECT DISTINCT ON (device_id) device_id, update_source, pending_reboot, collected_at
      FROM device_checkins
     ORDER BY device_id, collected_at DESC
  )`;

const UPDATE_SOURCE_OPTIONS = [
  { value: 'wsus', label: 'WSUS' },
  { value: 'microsoft_update', label: 'Microsoft Update' },
  { value: 'intune', label: 'Intune' },
  { value: 'dual_scan', label: 'Dual Scan' },
  { value: 'unknown', label: 'unbekannt' },
];

/**
 * Hersteller und Modell wie am Geraet (frontend/src/hardware.ts): Das BIOS
 * schreibt „LENOVO“ oder „Dell Inc.“, und bei Lenovo steht im Modell die
 * Maschinentyp-Nummer (21HD003LMZ), der lesbare Name in der Produktfamilie —
 * bei den uebrigen ist es umgekehrt.
 */
const MANUFACTURER_SQL = `CASE upper(trim(d.hardware->>'manufacturer'))
    WHEN 'LENOVO' THEN 'Lenovo'
    WHEN 'DELL INC.' THEN 'Dell'
    WHEN 'HP' THEN 'HP'
    WHEN 'HEWLETT-PACKARD' THEN 'HP'
    WHEN 'MICROSOFT CORPORATION' THEN 'Microsoft'
    WHEN 'ASUSTEK COMPUTER INC.' THEN 'ASUS'
    WHEN 'FUJITSU CLIENT COMPUTING LIMITED' THEN 'Fujitsu'
    WHEN 'FUJITSU' THEN 'Fujitsu'
    WHEN 'ACER' THEN 'Acer'
    ELSE d.hardware->>'manufacturer' END`;

const MODEL_SQL = `CASE WHEN upper(trim(d.hardware->>'manufacturer')) = 'LENOVO'
    THEN coalesce(d.hardware->>'family', d.hardware->>'model')
    ELSE coalesce(d.hardware->>'model', d.hardware->>'family') END`;

const days = (expr: string): string => `floor(extract(epoch FROM (${expr})) / 86400)::int`;

/** Die Geraete-Felder, die jede Quelle mitbringt; `d` ist das Geraet, `c` sein juengster Check-in. */
function deviceFields(): ReportField[] {
  return [
    { key: 'hostname', label: 'Gerät', type: 'text', sql: 'd.hostname' },
    {
      key: 'deviceStatus',
      label: 'Gerätestatus',
      type: 'enum',
      sql: 'd.status::text',
      options: [
        { value: 'active', label: 'aktiv' },
        { value: 'archived', label: 'archiviert' },
      ],
    },
    { key: 'hasAgent', label: 'Agent installiert', type: 'boolean', sql: '(d.enrolled_at IS NOT NULL)' },
    { key: 'adOu', label: 'Organisationseinheit', type: 'text', sql: 'd.ad_ou' },
    { key: 'osName', label: 'Betriebssystem', type: 'text', sql: 'd.os_name' },
    { key: 'osVersion', label: 'Windows-Version', type: 'text', sql: 'd.os_version' },
    { key: 'osBuild', label: 'Build', type: 'text', sql: 'd.os_build' },
    { key: 'agentVersion', label: 'Agent-Version', type: 'text', sql: 'd.agent_version' },
    {
      key: 'updateSource',
      label: 'Update-Quelle',
      type: 'enum',
      sql: `coalesce(c.update_source::text, 'unknown')`,
      options: UPDATE_SOURCE_OPTIONS,
    },
    { key: 'lastLogonUser', label: 'Zuletzt angemeldet', type: 'text', sql: 'd.last_logon_user' },
    { key: 'lastSeenAt', label: 'Letzter Check-in', type: 'date', sql: 'd.last_seen_at' },
    { key: 'lastBootAt', label: 'Letzter Neustart', type: 'date', sql: 'd.last_boot_at' },
  ];
}

// --- Quellen ------------------------------------------------------------------------

const DEVICES: ReportSource = {
  key: 'devices',
  label: 'Geräte',
  description: 'Eine Zeile je Gerät, mit offenen Updates, Patch-Alter, Neustart und Hardware.',
  rowLabel: 'Geräte',
  ctes: [OPEN_STATES, LATEST_CHECKIN],
  from: `devices d
    LEFT JOIN open_states o ON o.device_id = d.id
    LEFT JOIN latest_checkin c ON c.device_id = d.id`,
  deviceIdSql: 'd.id',
  fields: [
    ...deviceFields(),
    { key: 'enrolledAt', label: 'Registriert', type: 'date', sql: 'd.enrolled_at' },
    { key: 'pendingReboot', label: 'Neustart ausstehend', type: 'boolean', sql: 'coalesce(c.pending_reboot, false)' },
    { key: 'openUpdates', label: 'Offene Updates', type: 'number', sql: 'coalesce(o.open_updates, 0)::int' },
    {
      key: 'openSecurityUpdates',
      label: 'Offene Sicherheitsupdates',
      type: 'number',
      sql: 'coalesce(o.open_security_updates, 0)::int',
    },
    {
      key: 'patchAgeDays',
      label: 'Patch-Alter',
      type: 'number',
      unit: 'Tage',
      sql: days('now() - o.oldest_open_at'),
      hint: 'Seit wann das älteste offene Update offen ist; leer, wenn nichts offen ist.',
    },
    {
      key: 'patchAgeBucket',
      label: 'Patch-Alter (Stufe)',
      type: 'enum',
      sql: `CASE
          WHEN o.oldest_open_at IS NULL THEN 'none'
          WHEN o.oldest_open_at > now() - interval '7 days'  THEN 'lt7'
          WHEN o.oldest_open_at > now() - interval '14 days' THEN 'lt14'
          WHEN o.oldest_open_at > now() - interval '30 days' THEN 'lt30'
          WHEN o.oldest_open_at > now() - interval '90 days' THEN 'lt90'
          ELSE 'ge90' END`,
      options: [
        { value: 'none', label: 'nichts offen' },
        { value: 'lt7', label: 'bis 7 Tage' },
        { value: 'lt14', label: '7–14 Tage' },
        { value: 'lt30', label: '14–30 Tage' },
        { value: 'lt90', label: '30–90 Tage' },
        { value: 'ge90', label: 'über 90 Tage' },
      ],
    },
    {
      key: 'oldestSecurityOpenDays',
      label: 'Ältestes Sicherheitsupdate offen seit',
      type: 'number',
      unit: 'Tage',
      sql: days('now() - o.oldest_security_open_at'),
    },
    { key: 'daysSinceCheckin', label: 'Tage seit Check-in', type: 'number', unit: 'Tage', sql: days('now() - d.last_seen_at') },
    { key: 'daysSinceBoot', label: 'Tage seit Neustart', type: 'number', unit: 'Tage', sql: days('now() - d.last_boot_at') },
    {
      key: 'manufacturer',
      label: 'Hersteller',
      type: 'text',
      sql: MANUFACTURER_SQL,
      hint: 'Wie am Gerät: „Lenovo“ statt „LENOVO“, „Dell“ statt „Dell Inc.“.',
    },
    {
      key: 'model',
      label: 'Modell',
      type: 'text',
      sql: MODEL_SQL,
      hint: 'Wie am Gerät: bei Lenovo die Produktfamilie, sonst das Modell.',
    },
    { key: 'modelNumber', label: 'Modellnummer (BIOS)', type: 'text', sql: `d.hardware->>'model'` },
    { key: 'chassis', label: 'Gerätetyp', type: 'text', sql: `d.hardware->>'chassis'` },
    {
      key: 'memoryGb',
      label: 'Arbeitsspeicher',
      type: 'number',
      unit: 'GB',
      sql: `round((d.hardware->>'memoryBytes')::numeric / 1073741824)`,
    },
    { key: 'processor', label: 'Prozessor', type: 'text', sql: `d.hardware->'processor'->>'name'` },
    { key: 'tpmVersion', label: 'TPM-Version', type: 'text', sql: `d.hardware->'tpm'->>'version'` },
    { key: 'secureBoot', label: 'Secure Boot', type: 'boolean', sql: `(d.hardware->>'secureBoot')::boolean` },
    {
      key: 'bitLockerSystem',
      label: 'BitLocker (C:)',
      type: 'text',
      sql: `(SELECT v->>'bitLocker' FROM jsonb_array_elements(coalesce(d.hardware->'volumes', '[]'::jsonb)) v
              WHERE v->>'drive' = 'C:' LIMIT 1)`,
    },
  ],
};

const DEVICE_UPDATES: ReportSource = {
  key: 'deviceUpdates',
  label: 'Updates je Gerät',
  description: 'Eine Zeile je Gerät und Update: offen, installiert oder gescheitert, mit Zeitpunkten.',
  rowLabel: 'Update-Zustände',
  ctes: [LATEST_CHECKIN],
  from: `device_update_states s
    JOIN updates u ON u.id = s.update_id
    JOIN devices d ON d.id = s.device_id
    LEFT JOIN latest_checkin c ON c.device_id = d.id`,
  deviceIdSql: 'd.id',
  fields: [
    ...deviceFields(),
    { key: 'deviceId', label: 'Gerät (Kennung)', type: 'text', sql: 'd.id::text', hint: 'Zum Zählen verschiedener Geräte.' },
    { key: 'kbArticle', label: 'KB', type: 'text', sql: 'u.kb_article' },
    { key: 'title', label: 'Update', type: 'text', sql: 'u.title' },
    {
      key: 'classification',
      label: 'Update-Typ',
      type: 'enum',
      sql: classificationSql('u'),
      options: Object.entries(UPDATE_CLASSIFICATION_LABELS).map(([value, label]) => ({ value, label })),
    },
    {
      key: 'severity',
      label: 'Einstufung',
      type: 'text',
      sql: `coalesce(nullif(u.severity, ''), CASE WHEN u.is_security THEN 'Sicherheit' ELSE 'ohne Einstufung' END)`,
    },
    { key: 'isSecurity', label: 'Sicherheitsupdate', type: 'boolean', sql: 'u.is_security' },
    {
      key: 'state',
      label: 'Zustand',
      type: 'enum',
      sql: 's.state::text',
      options: [
        { value: 'available', label: 'offen' },
        { value: 'installed', label: 'installiert' },
        { value: 'failed', label: 'gescheitert' },
        { value: 'hidden', label: 'ausgeblendet' },
        { value: 'superseded', label: 'abgelöst' },
      ],
    },
    { key: 'firstAvailableAt', label: 'Erstmals angeboten', type: 'date', sql: 's.first_available_at' },
    { key: 'installedAt', label: 'Installiert am', type: 'date', sql: 's.installed_at' },
    {
      key: 'openDays',
      label: 'Offen seit',
      type: 'number',
      unit: 'Tage',
      sql: `CASE WHEN s.state = 'available' THEN ${days('now() - s.first_available_at')} END`,
    },
    {
      key: 'daysToInstall',
      label: 'Tage bis zur Installation',
      type: 'number',
      unit: 'Tage',
      sql: `CASE WHEN s.state = 'installed' AND s.installed_at >= s.first_available_at
                 THEN ${days('s.installed_at - s.first_available_at')} END`,
      hint: 'Nur, wo beide Zeitpunkte bekannt sind.',
    },
    {
      key: 'errorCode',
      label: 'Fehlercode',
      type: 'text',
      sql: `CASE WHEN s.hresult IS NULL OR s.hresult = 0 THEN NULL
                 ELSE '0x' || upper(lpad(to_hex(s.hresult::bigint & 4294967295), 8, '0')) END`,
    },
    { key: 'rebootRequired', label: 'Verlangt Neustart', type: 'boolean', sql: 'coalesce(s.reboot_required, false)' },
  ],
};

const INSTALL_JOBS: ReportSource = {
  key: 'installJobs',
  label: 'Installationsaufträge',
  description: 'Eine Zeile je Installationsauftrag und Gerät.',
  rowLabel: 'Aufträge',
  ctes: [LATEST_CHECKIN],
  from: `update_install_jobs j
    JOIN devices d ON d.id = j.device_id
    LEFT JOIN update_installations i ON i.id = j.installation_id
    LEFT JOIN latest_checkin c ON c.device_id = d.id
    LEFT JOIN LATERAL (
      SELECT count(*) FILTER (WHERE coalesce((x->>'offered')::boolean, false)
                                AND coalesce((x->>'resultCode')::int IN (2, 3), false)) AS installed,
             count(*) FILTER (WHERE coalesce((x->>'offered')::boolean, false)
                                AND NOT coalesce((x->>'resultCode')::int IN (2, 3), false)) AS failed,
             coalesce(bool_or(coalesce((x->>'rebootRequired')::boolean, false)), false) AS reboot
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(j.result) = 'array' THEN j.result ELSE '[]'::jsonb END) x
    ) r ON true`,
  deviceIdSql: 'd.id',
  fields: [
    ...deviceFields(),
    {
      key: 'jobState',
      label: 'Status',
      type: 'enum',
      sql: `CASE WHEN j.state = 'done' AND r.reboot AND (d.last_boot_at IS NULL OR d.last_boot_at <= coalesce(j.started_at, j.completed_at))
                 THEN 'awaitingReboot' ELSE j.state::text END`,
      options: [
        { value: 'pending', label: 'geplant' },
        { value: 'delivered', label: 'übermittelt' },
        { value: 'running', label: 'läuft' },
        { value: 'awaitingReboot', label: 'wartet auf Neustart' },
        { value: 'done', label: 'erledigt' },
        { value: 'failed', label: 'gescheitert' },
        { value: 'expired', label: 'verfallen' },
        { value: 'cancelled', label: 'abgebrochen' },
      ],
    },
    { key: 'createdBy', label: 'Angelegt von', type: 'text', sql: 'j.created_by' },
    { key: 'createdAt', label: 'Angelegt', type: 'date', sql: 'j.created_at' },
    { key: 'startedAt', label: 'Gestartet', type: 'date', sql: 'j.started_at' },
    { key: 'completedAt', label: 'Abgeschlossen', type: 'date', sql: 'j.completed_at' },
    {
      key: 'durationMinutes',
      label: 'Dauer',
      type: 'number',
      unit: 'Minuten',
      sql: `round(extract(epoch FROM (j.completed_at - j.started_at)) / 60)`,
    },
    { key: 'installedUpdates', label: 'Installierte Updates', type: 'number', sql: 'r.installed::int' },
    { key: 'failedUpdates', label: 'Gescheiterte Updates', type: 'number', sql: 'r.failed::int' },
    { key: 'rebootNeeded', label: 'Neustart nötig', type: 'boolean', sql: 'r.reboot' },
    { key: 'restartAfter', label: 'Neustart mitbestellt', type: 'boolean', sql: 'coalesce(i.restart_after, false)' },
    { key: 'error', label: 'Fehlermeldung', type: 'text', sql: 'j.error' },
  ],
};

const RESTART_JOBS: ReportSource = {
  key: 'restartJobs',
  label: 'Neustart-Aufträge',
  description: 'Eine Zeile je Neustart-Auftrag und Gerät, von Hand oder nach einer Installation.',
  rowLabel: 'Aufträge',
  ctes: [LATEST_CHECKIN],
  from: `restart_jobs j
    JOIN restart_requests q ON q.id = j.request_id
    JOIN devices d ON d.id = j.device_id
    LEFT JOIN latest_checkin c ON c.device_id = d.id`,
  deviceIdSql: 'd.id',
  fields: [
    ...deviceFields(),
    {
      key: 'restartState',
      label: 'Status',
      type: 'enum',
      sql: 'j.state::text',
      options: [
        { value: 'pending', label: 'geplant' },
        { value: 'delivered', label: 'zugestellt' },
        { value: 'notified', label: 'gemeldet' },
        { value: 'deferred', label: 'verschoben' },
        { value: 'restarting', label: 'startet neu' },
        { value: 'done', label: 'neu gestartet' },
        { value: 'failed', label: 'gescheitert' },
        { value: 'expired', label: 'verfallen' },
        { value: 'cancelled', label: 'abgebrochen' },
      ],
    },
    { key: 'automatic', label: 'Nach Installation', type: 'boolean', sql: '(q.installation_id IS NOT NULL)' },
    { key: 'reason', label: 'Grund', type: 'text', sql: 'q.reason' },
    { key: 'requestedBy', label: 'Angefordert von', type: 'text', sql: 'q.created_by' },
    { key: 'createdAt', label: 'Angefordert', type: 'date', sql: 'j.created_at' },
    { key: 'completedAt', label: 'Abgeschlossen', type: 'date', sql: 'j.completed_at' },
    {
      key: 'hoursToRestart',
      label: 'Stunden bis zum Neustart',
      type: 'number',
      unit: 'Stunden',
      sql: `CASE WHEN j.state = 'done' THEN round(extract(epoch FROM (j.completed_at - j.created_at)) / 3600, 1) END`,
    },
    { key: 'deferrals', label: 'Verschiebungen', type: 'number', sql: 'j.deferrals' },
    { key: 'restartUser', label: 'Benutzer', type: 'text', sql: 'j.last_user' },
    { key: 'error', label: 'Fehlermeldung', type: 'text', sql: 'j.error' },
  ],
};

const LOGONS: ReportSource = {
  key: 'logons',
  label: 'Anmeldungen',
  description: 'Eine Zeile je Anmeldung an einem Gerät (Agent ab 0.11.1).',
  rowLabel: 'Anmeldungen',
  ctes: [LATEST_CHECKIN],
  from: `device_logons l
    JOIN devices d ON d.id = l.device_id
    LEFT JOIN latest_checkin c ON c.device_id = d.id`,
  deviceIdSql: 'd.id',
  fields: [
    ...deviceFields(),
    { key: 'deviceId', label: 'Gerät (Kennung)', type: 'text', sql: 'd.id::text', hint: 'Zum Zählen verschiedener Geräte.' },
    { key: 'account', label: 'Konto', type: 'text', sql: 'l.user_name' },
    {
      key: 'logonKind',
      label: 'Art',
      type: 'enum',
      sql: 'l.kind',
      options: [
        { value: 'console', label: 'Konsole' },
        { value: 'cached', label: 'Konsole, offline' },
        { value: 'remote', label: 'Remotedesktop' },
      ],
    },
    { key: 'occurredAt', label: 'Zeitpunkt', type: 'date', sql: 'l.occurred_at' },
  ],
};

/**
 * Ueberschriften im Auswahlfeld. Was hier nicht steht, kommt unter die
 * Ueberschrift der Quelle selbst — Auftrag, Update, Anmeldung.
 */
const FIELD_GROUPS: Record<string, string> = {
  hostname: 'Gerät',
  deviceId: 'Gerät',
  deviceStatus: 'Gerät',
  hasAgent: 'Gerät',
  adOu: 'Gerät',
  lastLogonUser: 'Gerät',
  enrolledAt: 'Gerät',
  osName: 'Betriebssystem und Agent',
  osVersion: 'Betriebssystem und Agent',
  osBuild: 'Betriebssystem und Agent',
  agentVersion: 'Betriebssystem und Agent',
  updateSource: 'Betriebssystem und Agent',
  lastSeenAt: 'Check-in und Neustart',
  daysSinceCheckin: 'Check-in und Neustart',
  lastBootAt: 'Check-in und Neustart',
  daysSinceBoot: 'Check-in und Neustart',
  pendingReboot: 'Check-in und Neustart',
  openUpdates: 'Offene Updates',
  openSecurityUpdates: 'Offene Updates',
  patchAgeDays: 'Offene Updates',
  patchAgeBucket: 'Offene Updates',
  oldestSecurityOpenDays: 'Offene Updates',
  manufacturer: 'Hardware',
  model: 'Hardware',
  modelNumber: 'Hardware',
  chassis: 'Hardware',
  memoryGb: 'Hardware',
  processor: 'Hardware',
  tpmVersion: 'Hardware',
  secureBoot: 'Hardware',
  bitLockerSystem: 'Hardware',
};

const SOURCE_GROUPS: Record<string, string> = {
  devices: 'Gerät',
  deviceUpdates: 'Update',
  installJobs: 'Installationsauftrag',
  restartJobs: 'Neustart-Auftrag',
  logons: 'Anmeldung',
};

/** Die Felder nach Ueberschrift beisammen, die Ueberschriften in der Reihenfolge ihres ersten Feldes. */
function withGroups(source: ReportSource): ReportSource {
  const fields = source.fields.map((field) => ({
    ...field,
    group: field.group ?? FIELD_GROUPS[field.key] ?? SOURCE_GROUPS[source.key],
  }));
  const order = [...new Set(fields.map((f) => f.group))];
  return { ...source, fields: [...fields].sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group)) };
}

export const REPORT_SOURCES: readonly ReportSource[] = [DEVICES, DEVICE_UPDATES, INSTALL_JOBS, RESTART_JOBS, LOGONS].map(
  withGroups,
);

export function sourceOf(key: string): ReportSource | undefined {
  return REPORT_SOURCES.find((source) => source.key === key);
}
