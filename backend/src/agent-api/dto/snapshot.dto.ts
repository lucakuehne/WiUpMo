import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  Max,
  ValidateNested,
} from 'class-validator';
import { UpdateSource } from '../../database/enums.js';
import { HardwareInfoDto } from './hardware.dto.js';

/**
 * Ergebniscode der Windows-Update-API (`OperationResultCode`).
 * Wird als Zahl uebertragen, weil der Agent ihn genauso von COM erhaelt.
 */
export enum OperationResultCode {
  NotStarted = 0,
  InProgress = 1,
  Succeeded = 2,
  SucceededWithErrors = 3,
  Failed = 4,
  Aborted = 5,
}

export enum HistoryOperation {
  Installation = 'installation',
  Uninstallation = 'uninstallation',
  Other = 'other',
}

export class HostInfoDto {
  @IsString()
  @MaxLength(255)
  hostname: string;

  @IsString()
  @IsOptional()
  @MaxLength(255)
  osName?: string;

  @IsString()
  @IsOptional()
  @MaxLength(64)
  osVersion?: string;

  @IsString()
  @IsOptional()
  @MaxLength(64)
  osBuild?: string;

  /** `objectGUID` des Computerkontos, sofern das Geraet in einer Domaene ist. */
  @IsUUID()
  @IsOptional()
  adObjectGuid?: string;

  /** Zuletzt angemeldetes Konto, etwa `DOMAENE\benutzer`. Ab Agent 0.7.1. */
  @IsString()
  @IsOptional()
  @MaxLength(256)
  lastLogonUser?: string;

  /** Anzeigename dazu. Ab Agent 0.7.1. */
  @IsString()
  @IsOptional()
  @MaxLength(256)
  lastLogonDisplayName?: string;

  /** Letzter Neustart, UTC. Ab Agent 0.8.0. */
  @IsISO8601()
  @IsOptional()
  lastBootAt?: string;
}

export class UpdateSourceInfoDto {
  @IsEnum(UpdateSource)
  source: UpdateSource;

  @IsString()
  @IsOptional()
  @MaxLength(1024)
  wsusServerUrl?: string;

  /** Registry `UseWUServer` unter Policies\Microsoft\Windows\WindowsUpdate\AU. */
  @IsBoolean()
  @IsOptional()
  useWuServer?: boolean;

  /** Anzeigenamen der bei `IUpdateServiceManager2` registrierten Dienste. */
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(20)
  @IsOptional()
  registeredServices?: string[];

  @IsBoolean()
  @IsOptional()
  mdmEnrolled?: boolean;
}

export class AvailableUpdateDto {
  /** `IUpdateIdentity.UpdateID`. */
  @IsString()
  @MaxLength(128)
  updateId: string;

  @IsInt()
  @IsOptional()
  revisionNumber?: number;

  /** Ohne fuehrendes "KB". */
  @IsString()
  @IsOptional()
  @MaxLength(32)
  kbArticle?: string;

  @IsString()
  @MaxLength(1024)
  title: string;

  @IsString()
  @IsOptional()
  @MaxLength(32)
  severity?: string;

  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(32)
  @IsOptional()
  categories?: string[];

  @IsBoolean()
  @IsOptional()
  isSecurity?: boolean;

  @IsString()
  @IsOptional()
  @MaxLength(64)
  msrcNumber?: string;

  /**
   * Als Zeichenkette, nicht als Zahl: `MaxDownloadSize` kann groesser werden
   * als `Number.MAX_SAFE_INTEGER` sinnvoll traegt, und die Spalte ist bigint.
   */
  @IsString()
  @IsOptional()
  @MaxLength(32)
  sizeBytes?: string;

  @IsString()
  @IsOptional()
  @MaxLength(2048)
  supportUrl?: string;

  @IsBoolean()
  @IsOptional()
  rebootRequired?: boolean;
}

export class HistoryEntryDto {
  @IsString()
  @IsOptional()
  @MaxLength(128)
  updateId?: string;

  @IsInt()
  @IsOptional()
  revisionNumber?: number;

  @IsString()
  @IsOptional()
  @MaxLength(32)
  kbArticle?: string;

  @IsString()
  @MaxLength(1024)
  title: string;

  @IsEnum(HistoryOperation)
  operation: HistoryOperation;

  @IsInt()
  @Min(0)
  @Max(5)
  resultCode: OperationResultCode;

  /** Vorzeichenbehafteter 32-Bit-Wert; 0 bei Erfolg. */
  @IsInt()
  hresult: number;

  /** Zeitpunkt auf dem Geraet, in UTC. */
  @IsISO8601()
  occurredAt: string;

  @IsString()
  @IsOptional()
  @MaxLength(2048)
  supportUrl?: string;
}

/**
 * Zustand des Agents selbst.
 *
 * Beantwortet vom Backend aus, warum ein Geraet nicht vorankommt — die Antwort
 * stand bisher ausschliesslich in einer Protokolldatei auf dem Rechner, und
 * gerade die betroffenen Geraete sind oft nicht erreichbar.
 */
export class AgentLogEntryDto {
  @IsISO8601()
  at: string;

  @IsString()
  @MaxLength(16)
  level: string;

  @IsString()
  @MaxLength(1000)
  message: string;
}

export class AgentDiagnosticsDto {
  /** Wartende Snapshots. Wachsend heisst: kommt nicht durch. */
  @IsInt()
  @Min(0)
  queuedSnapshots: number;

  /** Zustand eines laufenden Selbst-Updates (`PendingSwap`, `Verifying`, …). */
  @IsString()
  @MaxLength(32)
  @IsOptional()
  selfUpdateState?: string;

  @IsString()
  @MaxLength(32)
  @IsOptional()
  selfUpdateTarget?: string;

  @IsISO8601()
  @IsOptional()
  selfUpdateStartedAt?: string;

  @IsBoolean()
  updaterTaskRegistered: boolean;

  /** Ob der Updater-Task eingeschaltet ist. Ab Agent 0.8.0. */
  @IsBoolean()
  @IsOptional()
  updaterTaskEnabled?: boolean;

  /** Letzter Lauf des Updater-Tasks, UTC. Ab Agent 0.8.0. */
  @IsISO8601()
  @IsOptional()
  updaterLastRunAt?: string;

  /** Ergebnis des letzten Laufs, wie die Aufgabenplanung es meldet (0 = erfolgreich). Ab Agent 0.8.0. */
  @IsInt()
  @IsOptional()
  updaterLastResult?: number;

  @IsString()
  @MaxLength(500)
  @IsOptional()
  lastError?: string;

  @IsISO8601()
  @IsOptional()
  lastErrorAt?: string;

  /**
   * Die juengsten Warnungen und Fehler aus dem Protokoll des Agents. Kein
   * vollstaendiges Protokoll und keine Zeitreihe — jeder Check-in bringt den
   * aktuellen Stand, aeltere werden ueberschrieben.
   */
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AgentLogEntryDto)
  @ArrayMaxSize(50)
  @IsOptional()
  recentLogs?: AgentLogEntryDto[];
}

export class SnapshotDto {
  /**
   * Vom Agent erzeugt. Traegt die Idempotenz: derselbe Snapshot darf beliebig
   * oft ankommen und wird genau einmal verarbeitet.
   */
  @IsUUID()
  snapshotId: string;

  /** Erfassungszeitpunkt auf dem Geraet, UTC. Nicht der Empfangszeitpunkt. */
  @IsISO8601()
  collectedAt: string;

  @IsString()
  @MaxLength(32)
  agentVersion: string;

  @ValidateNested()
  @Type(() => HostInfoDto)
  host: HostInfoDto;

  @ValidateNested()
  @Type(() => UpdateSourceInfoDto)
  updateSource: UpdateSourceInfoDto;

  @IsBoolean()
  pendingReboot: boolean;

  /**
   * Wer den Neustart verlangt, ab Agent 0.11.0: `windowsUpdate` (Windows
   * Update selbst) und `componentServicing` (Wartungsstack — Updates, aber
   * auch Features, Sprachpakete, DISM). Leer, wenn keiner aussteht. Nicht auf
   * diese Werte beschraenkt, aus demselben Grund wie bei den Anmeldungen.
   */
  @IsArray()
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  @ArrayMaxSize(10)
  @IsOptional()
  pendingRebootSources?: string[];

  /**
   * Vollstaendige Liste der offenen Updates. Bewusst vollstaendig und nicht
   * als Differenz: nur so laesst sich erkennen, dass ein Update verschwunden
   * ist, ohne installiert worden zu sein.
   *
   * Fehlt sie, war Windows Update auf dem Geraet nicht lesbar (Agents ab
   * 0.9.3). Der Check-in zaehlt trotzdem; die Update-Zustaende bleiben, wie
   * sie waren — eine leere Liste hiesse dagegen „nichts mehr offen".
   */
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AvailableUpdateDto)
  @ArrayMaxSize(2000)
  @IsOptional()
  availableUpdates?: AvailableUpdateDto[] | null;

  /** Installationshistorie seit dem letzten erfolgreichen Check-in. */
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => HistoryEntryDto)
  @ArrayMaxSize(2000)
  history: HistoryEntryDto[];

  /**
   * Die installierten Updates mit Typ und Einstufung — nur fuer den Katalog,
   * der Zustand der Geraete haengt nicht daran. Die Historie meldet als
   * Kategorie nur das Produkt; ohne diese Liste stuende alles, was nie als
   * offen gemeldet war, ohne Typ im Katalog. Agents ab 0.8.2, und nur wenn
   * sich die Menge geaendert hat.
   */
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AvailableUpdateDto)
  @ArrayMaxSize(2000)
  @IsOptional()
  installedUpdates?: AvailableUpdateDto[];

  /**
   * Optional: Aeltere Agents kennen das Feld nicht. Es ist der einzige Teil des
   * Snapshots, der nicht den Update-Zustand des Rechners beschreibt, sondern
   * den des Agents.
   */
  @ValidateNested()
  @Type(() => AgentDiagnosticsDto)
  @IsOptional()
  diagnostics?: AgentDiagnosticsDto;

  /**
   * Hardware des Geraets, ab Agent 0.10.0 — nur wenn sich etwas geaendert hat
   * und sonst einmal am Tag. Fehlt sie, bleibt die zuletzt gemeldete stehen.
   */
  @ValidateNested()
  @Type(() => HardwareInfoDto)
  @IsOptional()
  hardware?: HardwareInfoDto;

  /**
   * Anmeldungen seit den zuletzt gemeldeten, ab Agent 0.11.0. Fehlt die
   * Liste, kam nichts dazu.
   */
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => LogonDto)
  @ArrayMaxSize(500)
  @IsOptional()
  logons?: LogonDto[];

  /**
   * Wer gerade angemeldet ist, wie `query user` — ab Agent 0.11.1 mit jedem
   * Snapshot, leer heisst niemand. Fehlt die Liste, bleibt der letzte Stand.
   */
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SessionDto)
  @ArrayMaxSize(100)
  @IsOptional()
  sessions?: SessionDto[];
}

/** Eine Sitzung mit angemeldetem Benutzer. */
export class SessionDto {
  @IsInt()
  @Min(0)
  sessionId: number;

  @IsString()
  @MaxLength(256)
  user: string;

  @IsString()
  @MaxLength(184)
  @IsOptional()
  sid?: string;

  /** `console` oder `remote`; fehlt bei einer getrennten Sitzung ohne Verbindung. */
  @IsString()
  @MaxLength(32)
  @IsOptional()
  kind?: string;

  /** `active` oder `disconnected`. */
  @IsString()
  @MaxLength(32)
  state: string;

  @IsBoolean()
  @IsOptional()
  locked?: boolean;

  @IsISO8601()
  @IsOptional()
  logonAt?: string;

  @IsISO8601()
  @IsOptional()
  lastInputAt?: string;
}

/** Eine Anmeldung am Geraet, aus dem Sicherheitsprotokoll (Ereignis 4624). */
export class LogonDto {
  @IsISO8601()
  at: string;

  /** Konto mit Domaene, etwa `CONTOSO\lena`. */
  @IsString()
  @MaxLength(256)
  user: string;

  @IsString()
  @MaxLength(184)
  sid: string;

  /**
   * `console`, `remote` oder `cached` (Konsole mit zwischengespeicherten
   * Anmeldedaten). Nicht auf diese Werte beschraenkt: Ein neuerer Agent mit
   * einer weiteren Art soll nicht den ganzen Snapshot verlieren.
   */
  @IsString()
  @MaxLength(32)
  kind: string;
}
