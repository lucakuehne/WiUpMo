import { ReportDefinition } from './report-query.js';

/**
 * Vorbereitete Auswertungen. Sie stehen im Code, nicht in der Datenbank: Sie
 * gehoeren zur Version, lassen sich nicht aendern oder loeschen, nur als Kopie
 * speichern und dort anpassen.
 *
 * Die ersten sieben bilden die frueheren festen Auswertungen nach; was dort
 * ein Schwellwert aus den Einstellungen war, ist es hier auch.
 */
export interface SystemReport {
  id: string;
  name: string;
  description: string;
  definition: ReportDefinition;
}

const ACTIVE = { field: 'deviceStatus', op: 'in' as const, value: ['active'] };
const WITH_AGENT = { field: 'hasAgent', op: 'isTrue' as const };

export const SYSTEM_REPORTS: readonly SystemReport[] = [
  {
    id: 'system:compliance',
    name: 'Compliance',
    description: 'Geräte, auf denen ein Sicherheitsupdate länger offen ist als unter Einstellungen → Schwellwerte erlaubt.',
    definition: {
      source: 'devices',
      dimensions: [
        { field: 'hostname' },
        { field: 'adOu' },
        { field: 'openSecurityUpdates' },
        { field: 'oldestSecurityOpenDays' },
        { field: 'lastSeenAt' },
        { field: 'pendingReboot' },
      ],
      measures: [],
      filters: [ACTIVE, { field: 'oldestSecurityOpenDays', op: 'gt', value: { setting: 'criticalOpenDays' } }],
      sort: [{ column: 'd3', dir: 'desc' }],
    },
  },
  {
    id: 'system:patch-age',
    name: 'Patch-Alter',
    description: 'Geräte nach dem Alter ihres ältesten offenen Updates.',
    definition: {
      source: 'devices',
      dimensions: [{ field: 'patchAgeBucket' }],
      measures: [{ aggregate: 'count' }],
      filters: [ACTIVE, WITH_AGENT],
      sort: [{ column: 'd0', dir: 'asc' }],
      chart: { type: 'bar' },
    },
  },
  {
    id: 'system:os-builds',
    name: 'Betriebssystem-Builds',
    description: 'Wie viele Geräte auf welchem Build stehen.',
    definition: {
      source: 'devices',
      dimensions: [{ field: 'osName' }, { field: 'osBuild' }],
      measures: [{ aggregate: 'count' }],
      filters: [ACTIVE, WITH_AGENT],
      sort: [{ column: 'm0', dir: 'desc' }],
    },
  },
  {
    id: 'system:update-sources',
    name: 'Update-Quellen',
    description: 'Geräte je Update-Quelle, mit dem mittleren Patch-Alter.',
    definition: {
      source: 'devices',
      dimensions: [{ field: 'updateSource' }],
      measures: [{ aggregate: 'count' }, { aggregate: 'median', field: 'patchAgeDays' }],
      filters: [ACTIVE, WITH_AGENT],
      sort: [{ column: 'm0', dir: 'desc' }],
      chart: { type: 'pie' },
    },
  },
  {
    id: 'system:stale-agents',
    name: 'Stumme Agents',
    description: 'Geräte mit Agent, die sich länger nicht gemeldet haben als unter Einstellungen → Schwellwerte erlaubt.',
    definition: {
      source: 'devices',
      dimensions: [
        { field: 'hostname' },
        { field: 'adOu' },
        { field: 'lastSeenAt' },
        { field: 'daysSinceCheckin' },
        { field: 'agentVersion' },
      ],
      measures: [],
      filters: [ACTIVE, WITH_AGENT, { field: 'lastSeenAt', op: 'olderThanDays', value: { setting: 'staleAgentDays' } }],
      sort: [{ column: 'd3', dir: 'desc' }],
    },
  },
  {
    id: 'system:missing-agents',
    name: 'Ohne Agent',
    description: 'Im AD bekannt, aber ohne Agent — die Lücke im Deployment.',
    definition: {
      source: 'devices',
      dimensions: [{ field: 'hostname' }, { field: 'adOu' }, { field: 'osName' }],
      measures: [],
      filters: [ACTIVE, { field: 'hasAgent', op: 'isFalse' }],
      sort: [{ column: 'd1', dir: 'asc' }],
    },
  },
  {
    id: 'system:time-to-patch',
    name: 'Time-to-Patch',
    description: 'Tage vom ersten Angebot bis zur Installation, je Einstufung.',
    definition: {
      source: 'deviceUpdates',
      dimensions: [{ field: 'severity' }],
      measures: [
        { aggregate: 'count' },
        { aggregate: 'median', field: 'daysToInstall' },
        { aggregate: 'p90', field: 'daysToInstall' },
      ],
      filters: [{ field: 'state', op: 'in', value: ['installed'] }, { field: 'daysToInstall', op: 'notEmpty' }],
      sort: [{ column: 'm0', dir: 'desc' }],
    },
  },
  {
    id: 'system:failures',
    name: 'Fehlschläge',
    description: 'Gescheiterte Installationen, nach Update und Fehlercode.',
    definition: {
      source: 'deviceUpdates',
      dimensions: [{ field: 'kbArticle' }, { field: 'title' }, { field: 'errorCode' }],
      measures: [{ aggregate: 'countDistinct', field: 'deviceId', label: 'Geräte' }],
      filters: [{ field: 'state', op: 'in', value: ['failed'] }],
      sort: [{ column: 'm0', dir: 'desc' }],
      limit: 100,
    },
  },
  {
    id: 'system:hardware-models',
    name: 'Gerätemodelle',
    description: 'Welche Modelle im Einsatz sind, mit Arbeitsspeicher und Secure Boot.',
    definition: {
      source: 'devices',
      dimensions: [{ field: 'manufacturer' }, { field: 'model' }],
      measures: [
        { aggregate: 'count' },
        { aggregate: 'avg', field: 'memoryGb' },
        { aggregate: 'shareTrue', field: 'secureBoot' },
      ],
      filters: [ACTIVE, { field: 'model', op: 'notEmpty' }],
      sort: [{ column: 'm0', dir: 'desc' }],
      hierarchy: 1,
    },
  },
  {
    id: 'system:installations-per-month',
    name: 'Installationen je Monat',
    description: 'Installationsaufträge je Monat und Status.',
    definition: {
      source: 'installJobs',
      dimensions: [{ field: 'createdAt', bucket: 'month' }, { field: 'jobState' }],
      measures: [{ aggregate: 'count' }, { aggregate: 'sum', field: 'installedUpdates' }],
      filters: [],
      sort: [{ column: 'd0', dir: 'desc' }, { column: 'd1', dir: 'asc' }],
    },
  },
  {
    id: 'system:restart-deferrals',
    name: 'Neustarts: Verschieben',
    description: 'Wie oft Benutzer Neustarts verschieben und wie lange es bis zum Neustart dauert.',
    definition: {
      source: 'restartJobs',
      dimensions: [{ field: 'automatic' }],
      measures: [
        { aggregate: 'count' },
        { aggregate: 'avg', field: 'deferrals' },
        { aggregate: 'median', field: 'hoursToRestart' },
      ],
      filters: [],
      chart: null,
    },
  },
  {
    id: 'system:logons-per-account',
    name: 'Anmeldungen je Konto',
    description: 'Wer sich wo anmeldet: Anzahl Anmeldungen und Geräte je Konto in den letzten 30 Tagen.',
    definition: {
      source: 'logons',
      dimensions: [{ field: 'account' }],
      measures: [
        { aggregate: 'count' },
        { aggregate: 'countDistinct', field: 'deviceId', label: 'Geräte' },
        { aggregate: 'max', field: 'occurredAt', label: 'Zuletzt' },
      ],
      filters: [{ field: 'occurredAt', op: 'withinDays', value: 30 }],
      sort: [{ column: 'm0', dir: 'desc' }],
    },
  },
];
