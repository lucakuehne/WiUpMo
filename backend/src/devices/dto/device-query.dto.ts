import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { AgentUpdateJobState, DeviceStatus, UpdateSource } from '../../database/enums.js';

const toInt = () =>
  Transform(({ value }) => (value === undefined || value === '' ? undefined : Number(value)));

/**
 * Ein Wert oder mehrere: `?ou=a` und `?ou=a&ou=b` kommen beide als Liste an.
 * Wiederholte Parameter statt Komma-Liste — in einem DN stehen Kommas.
 */
const toArray = () =>
  Transform(({ value }) =>
    value === undefined || value === '' ? undefined : (Array.isArray(value) ? value : [value]).filter((v) => v !== ''),
  );

const toBool = () =>
  Transform(({ value }) =>
    value === undefined || value === '' ? undefined : ['1', 'true', 'yes'].includes(String(value).toLowerCase()),
  );

/**
 * Sortierbare Spalten als feste Liste. Der Wert geht in die
 * `ORDER BY`-Klausel — er darf niemals frei aus der Anfrage stammen.
 */
export const DEVICE_SORT_FIELDS = [
  'hostname',
  'lastSeenAt',
  'osBuild',
  'openUpdates',
  'openSecurityUpdates',
  'patchAgeDays',
  'updateSource',
  'agentVersion',
  'lastLogonUser',
  'lastBootAt',
] as const;

export type DeviceSortField = (typeof DEVICE_SORT_FIELDS)[number];

export class DeviceQueryDto {
  @toInt()
  @IsInt()
  @Min(1)
  @IsOptional()
  page: number = 1;

  @toInt()
  @IsInt()
  @Min(1)
  @Max(200)
  @IsOptional()
  limit: number = 25;

  @IsIn(DEVICE_SORT_FIELDS)
  @IsOptional()
  sortBy: DeviceSortField = 'hostname';

  @IsIn(['asc', 'desc'])
  @IsOptional()
  sortDir: 'asc' | 'desc' = 'asc';

  /** Freitext auf Hostname, OU und zuletzt angemeldeten Benutzer. */
  @IsString()
  @MaxLength(128)
  @IsOptional()
  search?: string;

  @IsEnum(DeviceStatus)
  @IsOptional()
  status?: DeviceStatus;

  /**
   * Organisationseinheiten als DN, jeweils einschliesslich aller
   * darunterliegenden; mehrere verknuepft mit „oder“.
   *
   * Der Unterbaum ist die einzig brauchbare Auslegung: Wer im Baum auf
   * `OU=Clients` klickt, meint die Notebooks und Arbeitsplaetze darunter mit —
   * direkt in einer Zwischenebene liegen selten Konten.
   */
  @toArray()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(512, { each: true })
  @IsOptional()
  ou?: string[];

  /** Genau diese gemeldeten Agent-Versionen, eine oder mehrere. */
  @toArray()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(32, { each: true })
  @IsOptional()
  agentVersion?: string[];

  /** Eine oder mehrere Update-Quellen. */
  @toArray()
  @IsArray()
  @ArrayMaxSize(10)
  @IsEnum(UpdateSource, { each: true })
  @IsOptional()
  updateSource?: UpdateSource[];

  /** Nur Geraete, deren letzter Check-in laenger als N Tage zurueckliegt. */
  @toInt()
  @IsInt()
  @Min(0)
  @Max(3650)
  @IsOptional()
  staleDays?: number;

  /**
   * Nur Geraete, deren letzter Neustart laenger als N Tage zurueckliegt.
   * Geraete ohne bekannten Neustart (Agents vor 0.8.0) fallen heraus: Von
   * ihnen laesst sich das nicht sagen.
   */
  @toInt()
  @IsInt()
  @Min(0)
  @Max(3650)
  @IsOptional()
  notRebootedDays?: number;

  /** Mindestens so viele offene Updates. */
  @toInt()
  @IsInt()
  @Min(0)
  @Max(10000)
  @IsOptional()
  openUpdatesMin?: number;

  /** Hoechstens so viele offene Updates; 0 heisst: nichts offen. */
  @toInt()
  @IsInt()
  @Min(0)
  @Max(10000)
  @IsOptional()
  openUpdatesMax?: number;

  /** `true` nur mit ausstehendem Neustart, `false` nur ohne, weggelassen: egal. */
  @toBool()
  @IsBoolean()
  @IsOptional()
  pendingReboot?: boolean;

  /** Nur Geraete mit mindestens einem offenen sicherheitsrelevanten Update. */
  @toBool()
  @IsBoolean()
  @IsOptional()
  hasOpenSecurity?: boolean;

  /**
   * `false` sind die Geraete, die sich noch nie gemeldet haben — die
   * Deployment-Luecke. `true` ist die Gegenprobe, weggelassen: egal.
   */
  @toBool()
  @IsBoolean()
  @IsOptional()
  hasAgent?: boolean;
}

/**
 * Eine Auswahl aus der Geraeteliste, fuer Aktionen auf mehreren Geraeten.
 *
 * Im Koerper statt als Abfrageparameter: Bei einer grossen Auswahl wuerde die
 * Adresse zu lang.
 */
export class DeviceSelectionDto {
  @IsArray()
  @IsUUID('4', { each: true })
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  ids: string[];
}

export class DeviceBulkDeleteResultDto {
  deleted: number;

  /** Ausgewaehlt, aber nicht archiviert oder nicht mehr vorhanden. */
  skipped: number;
}

export class DeviceOuQueryDto {
  @IsEnum(DeviceStatus)
  @IsOptional()
  status?: DeviceStatus;
}

/** Ein Knoten der OU-Navigation: der DN und die Zahl der Geraete darin. */
export class DeviceOuDto {
  dn: string;

  /** Nur die unmittelbar in dieser Einheit liegenden; Untereinheiten zaehlen eigene. */
  devices: number;
}

export class DeviceListItemDto {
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

  /** Zuletzt angemeldetes Konto und sein Anzeigename; nur von Agents ab 0.7.1. */
  lastLogonUser: string | null;
  lastLogonDisplayName: string | null;

  /** Letzter Neustart; nur von Agents ab 0.8.0. */
  lastBootAt: string | null;

  updateSource: UpdateSource | null;
  pendingReboot: boolean;

  /** Wer den Neustart verlangt (`windowsUpdate`, `componentServicing`); null vor Agent 0.11.0. */
  pendingRebootSources: string[] | null;

  openUpdates: number;
  openSecurityUpdates: number;

  /**
   * Zielversion und Zustand eines noch offenen Update-Auftrags, sonst `null`.
   *
   * Flach statt als eigenes Objekt: Zwei Felder rechtfertigen keine eigene
   * Klasse, und das Swagger-Plugin leitet aus einem eingebetteten Objekttyp
   * ohnehin kein Schema ab.
   */
  updateJobVersion: string | null;
  updateJobState: AgentUpdateJobState | null;

  /**
   * Alter des aeltesten offenen Updates in Tagen — die eine Kennzahl, nach der
   * sich die Flotte sortieren laesst. `null`, wenn nichts offen ist.
   */
  patchAgeDays: number | null;
}

export class DeviceListDto {
  items: DeviceListItemDto[];
  total: number;
  page: number;
  limit: number;
}
