import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  MAX_CHECK_INTERVAL_MINUTES,
  MAX_INSTALL_EXPIRY_DAYS,
  MAX_SPREAD_MINUTES,
  MIN_CHECK_INTERVAL_MINUTES,
  MIN_SEARCH_INTERVAL_MINUTES,
  MAX_SEARCH_INTERVAL_MINUTES,
  MIN_INSTALL_EXPIRY_DAYS,
  RESTART_LIMITS,
} from '../settings.types.js';

const toInt = () =>
  Transform(({ value }) => (value === undefined || value === '' ? undefined : Number(value)));

export class EnrollmentTokenDto {
  /**
   * Leer lassen erzeugt ein neues Token. Die Mindestlaenge gilt nur fuer
   * selbst vergebene Werte — erzeugte sind ohnehin laenger.
   */
  @IsString()
  @MinLength(16, { message: 'Das Enrollment-Token muss mindestens 16 Zeichen lang sein.' })
  @MaxLength(512)
  @IsOptional()
  token?: string;
}

export class AgentSettingsDto {
  /** In Minuten, ganzzahlig — von zwei Minuten bis zu sechs Stunden. */
  @toInt()
  @IsInt()
  @Min(MIN_CHECK_INTERVAL_MINUTES)
  @Max(MAX_CHECK_INTERVAL_MINUTES)
  @IsOptional()
  checkIntervalMinutes?: number;

  /** In Minuten, ganzzahlig — von fuenf Minuten bis zu einem Tag. */
  @toInt()
  @IsInt()
  @Min(MIN_SEARCH_INTERVAL_MINUTES)
  @Max(MAX_SEARCH_INTERVAL_MINUTES)
  @IsOptional()
  searchIntervalMinutes?: number;
}

export class AgentSettingsViewDto {
  /**
   * Wird ausgeliefert, anders als das AD-Passwort: Man braucht es bei jeder
   * Agent-Installation.
   */
  enrollmentToken: string;

  checkIntervalMinutes: number;

  /** Wie oft ein Agent online nach Updates sucht (ab 0.10.1). */
  searchIntervalMinutes: number;
}

export class AuthSettingsDto {
  @IsBoolean()
  @IsOptional()
  localEnabled?: boolean;

  @IsBoolean()
  @IsOptional()
  ldapEnabled?: boolean;

  /**
   * Muss `{username}` enthalten — ohne den Platzhalter wuerde jede Anmeldung
   * denselben Bind-Namen benutzen, und die Pruefung waere wertlos.
   */
  @IsString()
  @MaxLength(256)
  @Matches(/\{username\}/, { message: 'Die Vorlage muss {username} enthalten.' })
  @IsOptional()
  userDnTemplate?: string;

  @IsArray()
  @IsString({ each: true })
  @MaxLength(512, { each: true })
  @ArrayMaxSize(50)
  @IsOptional()
  allowedGroups?: string[];

}

export class AuthSettingsViewDto {
  localEnabled: boolean;
  ldapEnabled: boolean;
  userDnTemplate: string;
  allowedGroups: string[];
}

export class AdSettingsDto {
  /**
   * Nur `ldap://` und `ldaps://`. Ein Tippfehler im Schema fuehrt sonst zu
   * einem Verbindungsfehler, dessen Ursache man dem Text nicht ansieht.
   */
  @IsString()
  @MaxLength(512)
  @Matches(/^$|^ldaps?:\/\/\S+$/, {
    message: 'Die Adresse muss mit ldap:// oder ldaps:// beginnen.',
  })
  @IsOptional()
  url?: string;

  @IsString()
  @MaxLength(512)
  @IsOptional()
  baseDn?: string;

  @IsArray()
  @IsString({ each: true })
  @MaxLength(512, { each: true })
  @ArrayMaxSize(50)
  @IsOptional()
  searchBases?: string[];

  /**
   * PEM. Die Musterpruefung faengt den haeufigsten Fehler ab: eine
   * DER-kodierte `.cer`-Datei, die als Binaersalat ankommt.
   */
  @IsString()
  @MaxLength(65536)
  @Matches(/^$|-----BEGIN CERTIFICATE-----/, {
    message: 'Das Zertifikat muss im PEM-Format vorliegen und mit -----BEGIN CERTIFICATE----- beginnen.',
  })
  @IsOptional()
  caCertificate?: string;

  @IsString()
  @MaxLength(512)
  @IsOptional()
  bindDn?: string;

  /** Leer lassen heisst "unveraendert". */
  @IsString()
  @MaxLength(512)
  @IsOptional()
  bindPassword?: string;

  @IsIn(['guided', 'custom'])
  @IsOptional()
  filterMode?: 'guided' | 'custom';

  @IsBoolean()
  @IsOptional()
  excludeDisabled?: boolean;

  @IsBoolean()
  @IsOptional()
  excludeServers?: boolean;

  /** Nur im Modus `custom` wirksam. */
  @IsString()
  @MaxLength(512)
  @IsOptional()
  filter?: string;

  @toInt()
  @IsInt()
  @Min(1)
  @Max(5000)
  @IsOptional()
  pageSize?: number;

  /**
   * Untergrenze von 5 Minuten: Ein Abgleich liest die gesamte Domaene und
   * belastet den Domaenencontroller. Wer ihn im Minutentakt laufen liesse,
   * faende den Fehler erst im DC-Protokoll.
   */
  @toInt()
  @IsInt()
  @Min(5)
  @Max(10080)
  @IsOptional()
  intervalMinutes?: number;

  @toInt()
  @IsInt()
  @Min(0)
  @Max(3600)
  @IsOptional()
  startupDelaySeconds?: number;

  @IsBoolean()
  @IsOptional()
  tlsRejectUnauthorized?: boolean;

  @toInt()
  @IsInt()
  @Min(5)
  @Max(600)
  @IsOptional()
  timeoutSeconds?: number;
}

export class ThresholdSettingsDto {
  @toInt()
  @IsInt()
  @Min(1)
  @Max(365)
  @IsOptional()
  staleAgentDays?: number;

  @toInt()
  @IsInt()
  @Min(1)
  @Max(365)
  @IsOptional()
  criticalOpenDays?: number;

  @toInt()
  @IsInt()
  @Min(1)
  @Max(365)
  @IsOptional()
  pendingRebootDays?: number;
}

export class RetentionSettingsDto {
  /**
   * Untergrenze von 7 Tagen. Der Aufbewahrungsjob loescht endgueltig; ein
   * versehentlicher Wert von 1 waere nicht rueckgaengig zu machen.
   */
  @toInt()
  @IsInt()
  @Min(7)
  @Max(3650)
  @IsOptional()
  eventDays?: number;

  @toInt()
  @IsInt()
  @Min(7)
  @Max(3650)
  @IsOptional()
  checkinDays?: number;
}

export class InstallSettingsDto {
  @toInt()
  @IsInt()
  @Min(MIN_INSTALL_EXPIRY_DAYS)
  @Max(MAX_INSTALL_EXPIRY_DAYS)
  @IsOptional()
  expiryDays?: number;

  @toInt()
  @IsInt()
  @Min(0)
  @Max(MAX_SPREAD_MINUTES)
  @IsOptional()
  spreadMinutes?: number;
}

export class InstallSettingsViewDto {
  expiryDays: number;
  /** Vorgabe der Streuung in Minuten, 0 bis 240. */
  spreadMinutes: number;
}

/** Wie ein angeforderter Neustart beim Benutzer ablaeuft; nicht gesendete Felder bleiben. */
export class RestartSettingsDto {
  @IsArray()
  @IsInt({ each: true })
  @Min(RESTART_LIMITS.deferralMinutes.min, { each: true })
  @Max(RESTART_LIMITS.deferralMinutes.max, { each: true })
  @ArrayMaxSize(RESTART_LIMITS.deferralMinutes.maxOptions)
  @IsOptional()
  deferralMinutes?: number[];

  /** Null blendet „bis morgen" aus. */
  @IsInt()
  @Min(0)
  @Max(23)
  @IsOptional()
  nextMorningHour?: number | null;

  @toInt()
  @IsInt()
  @Min(RESTART_LIMITS.maxDeferrals.min)
  @Max(RESTART_LIMITS.maxDeferrals.max)
  @IsOptional()
  maxDeferrals?: number;

  @toInt()
  @IsInt()
  @Min(RESTART_LIMITS.deadlineHours.min)
  @Max(RESTART_LIMITS.deadlineHours.max)
  @IsOptional()
  deadlineHours?: number;

  @toInt()
  @IsInt()
  @Min(RESTART_LIMITS.countdownMinutes.min)
  @Max(RESTART_LIMITS.countdownMinutes.max)
  @IsOptional()
  countdownMinutes?: number;

  /** Mit Platzhaltern; leer zeigt die Meldung nur Ueberschrift und Frist. */
  @IsString()
  @MaxLength(RESTART_LIMITS.promptTextLength)
  @IsOptional()
  promptText?: string;

  @toInt()
  @IsInt()
  @Min(RESTART_LIMITS.expiryDays.min)
  @Max(RESTART_LIMITS.expiryDays.max)
  @IsOptional()
  expiryDays?: number;

  /** BitLocker beim Neustart nach einer Installation fuer einen Neustart aussetzen. */
  @IsBoolean()
  @IsOptional()
  suspendBitLocker?: boolean;
}

export class RestartSettingsViewDto {
  deferralMinutes: number[];
  nextMorningHour: number | null;
  maxDeferrals: number;
  deadlineHours: number;
  countdownMinutes: number;
  promptText: string;
  expiryDays: number;
  suspendBitLocker: boolean;
}

/** Ansicht der AD-Einstellungen ohne das Passwort. */
export class AdSettingsViewDto {
  url: string;
  baseDn: string;
  searchBases: string[];

  /** Die Bereiche nach Auflösung: untergeordnete Auswahlen entfernt. */
  effectiveSearchBases: string[];

  /** Nur, ob eines hinterlegt ist — das Zertifikat selbst geht mit. */
  caCertificate: string;

  bindDn: string;
  bindPasswordSet: boolean;
  filterMode: 'guided' | 'custom';
  excludeDisabled: boolean;
  excludeServers: boolean;
  filter: string;

  /** Der tatsaechlich verwendete Ausdruck, auch im gefuehrten Modus. */
  effectiveFilter: string;

  pageSize: number;
  intervalMinutes: number;
  startupDelaySeconds: number;
  tlsRejectUnauthorized: boolean;
  timeoutSeconds: number;

  /** Abgeleitet: gesetzt, sobald Adresse und Suchwurzel gefuellt sind. */
  configured: boolean;
}

export class ThresholdSettingsViewDto {
  staleAgentDays: number;
  criticalOpenDays: number;
  pendingRebootDays: number;
}

export class RetentionSettingsViewDto {
  eventDays: number;
  checkinDays: number;
}

export class SettingsViewDto {
  agent: AgentSettingsViewDto;
  ad: AdSettingsViewDto;
  auth: AuthSettingsViewDto;
  thresholds: ThresholdSettingsViewDto;
  retention: RetentionSettingsViewDto;
  install: InstallSettingsViewDto;
  restart: RestartSettingsViewDto;
}
