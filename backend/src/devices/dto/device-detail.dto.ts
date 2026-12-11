import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { HardwareInfoDto } from '../../agent-api/dto/hardware.dto.js';
import { AgentDiagnosticsDto, SessionDto } from '../../agent-api/dto/snapshot.dto.js';
import { DeviceStatus, UpdateEventType, UpdateSource, UpdateState } from '../../database/enums.js';

/** Ein Installationsversuch aus der Historie des Geraets. */
export class InstallAttemptDto {
  /** Zeitpunkt auf dem Geraet. */
  occurredAt: string;

  /** Installiert — bei einem weiter offenen Update meist eine fruehere Revision. */
  succeeded: boolean;

  /**
   * Nur eingespielt, der Abschluss steht beim Neustart aus (`0x80242014`).
   * Zaehlt zu `succeeded`, ist aber noch nicht fertig — bei Funktionsupdates
   * die Regel: Das eigentliche Upgrade laeuft erst waehrend des Neustarts.
   */
  staged: boolean;

  resultCode: number | null;
  hresult: number | null;
}

export class DeviceUpdateDto {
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

  /**
   * Eingespielt, der Abschluss steht bis zum Neustart aus (`0x80242014`).
   * Windows bietet es bis dahin weiter an; installieren laesst es sich nicht.
   */
  awaitingReboot: boolean;

  /**
   * Vor dem letzten Neustart eingespielt und danach weiter angeboten: Der
   * Neustart hat es nicht abgeschlossen (siehe `notCompletedByRebootSql`).
   */
  notCompletedByReboot: boolean;

  /**
   * Bisherige Installationsversuche, neueste zuerst — nur bei offenen
   * Updates. Ein offenes Update mit Versuchen ist eines, an dem Windows
   * gescheitert ist und das es weiter anbietet.
   */
  attempts: InstallAttemptDto[];
}

export class DeviceCheckinDto {
  id: string;
  collectedAt: string;
  reportedAt: string;
  agentVersion: string | null;
  updateSource: UpdateSource;
  wsusServerUrl: string | null;
  pendingReboot: boolean;

  /** Wer den Neustart verlangt (`windowsUpdate`, `componentServicing`); null vor Agent 0.11.0. */
  pendingRebootSources: string[] | null;
}

/** Eine Anmeldung aus dem Verlauf eines Kontos. */
export class DeviceLogonDto {
  at: string;

  /** `console`, `remote` oder `cached` (Konsole, zwischengespeicherte Anmeldedaten). */
  kind: string;
}

/** Ein Konto, das sich am Geraet angemeldet hat. */
export class DeviceLogonUserDto {
  /** Konto mit Domaene, wie zuletzt gemeldet. */
  user: string;
  sid: string;
  lastLogonAt: string;
  lastKind: string;

  /** Alle aufbewahrten Anmeldungen dieses Kontos. */
  logons: number;

  /** Die juengsten Anmeldungen, neueste zuerst, hoechstens 200. */
  history: DeviceLogonDto[];
}

export class DeviceDetailDto {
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

  /** Zuletzt angemeldetes Konto und sein Anzeigename; nur von Agents ab 0.7.1. */
  lastLogonUser: string | null;
  lastLogonDisplayName: string | null;

  /** Letzter Neustart; nur von Agents ab 0.8.0. */
  lastBootAt: string | null;

  /**
   * Selbstauskunft des Agents aus dem letzten Check-in. `null` bei einem Geraet
   * ohne Agent oder mit einer Version, die das Feld noch nicht schickt.
   */
  @ApiProperty({ type: () => AgentDiagnosticsDto, nullable: true, required: false })
  agentDiagnostics: AgentDiagnosticsDto | null;

  /** Hardware laut Agent (ab 0.10.0); `null`, solange keine gemeldet wurde. */
  @ApiProperty({ type: () => HardwareInfoDto, nullable: true, required: false })
  hardware: HardwareInfoDto | null;

  /** Wann der Agent sie zuletzt geschickt hat — bei Aenderung und einmal am Tag. */
  hardwareReportedAt: string | null;

  /**
   * Wer beim letzten Check-in angemeldet war, wie `query user` (Agent ab
   * 0.11.1); leer heisst niemand, `null` noch nie gemeldet.
   */
  @ApiProperty({ type: () => [SessionDto], nullable: true, required: false })
  sessions: SessionDto[] | null;

  /** Zeitpunkt dieses Stands. */
  sessionsReportedAt: string | null;

  /** Wann das Geraet zuletzt Update-Daten geliefert, also erfolgreich gesucht hat. */
  lastUpdateScanAt: string | null;

  /** Alle aktuellen Zustaende, offene zuerst. */
  updates: DeviceUpdateDto[];

  /** Die letzten Check-ins, neueste zuerst. */
  checkins: DeviceCheckinDto[];
}

export class ArchiveDeviceDto {
  @IsString()
  @MaxLength(512)
  @IsOptional()
  reason?: string;
}

export class TimelineQueryDto {
  @Transform(({ value }) => (value === undefined || value === '' ? undefined : Number(value)))
  @IsInt()
  @Min(1)
  @Max(500)
  @IsOptional()
  limit: number = 100;

  @Transform(({ value }) => (value === undefined || value === '' ? undefined : Number(value)))
  @IsInt()
  @Min(0)
  @IsOptional()
  offset: number = 0;
}

export class TimelineEntryDto {
  id: string;
  eventType: UpdateEventType;
  occurredAt: string;
  reportedAt: string;
  kbArticle: string | null;
  title: string;
  isSecurity: boolean;
  details: Record<string, unknown> | null;
}

export class TimelineDto {
  items: TimelineEntryDto[];
  total: number;
}
