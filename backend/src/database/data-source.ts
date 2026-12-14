import 'reflect-metadata';
import { config as loadDotenv } from 'dotenv';
import { DataSource, DataSourceOptions } from 'typeorm';
import { AgentDiagnostics1789200000000 } from '../../migrations/1789200000000-AgentDiagnostics.js';
import { AgentReleaseSize1788480000000 } from '../../migrations/1788480000000-AgentReleaseSize.js';
import { InitialSchema1788307200000 } from '../../migrations/1788307200000-InitialSchema.js';
import { InstallJobs1793577600000 } from '../../migrations/1793577600000-InstallJobs.js';
import { Installations1793836800000 } from '../../migrations/1793836800000-Installations.js';
import { UserPreferences1793923200000 } from '../../migrations/1793923200000-UserPreferences.js';
import { UniqueUpdateEvents1794009600000 } from '../../migrations/1794009600000-UniqueUpdateEvents.js';
import { RemoveStoreApps1794096000000 } from '../../migrations/1794096000000-RemoveStoreApps.js';
import { AgentRollouts1794182400000 } from '../../migrations/1794182400000-AgentRollouts.js';
import { RestartJobs1794268800000 } from '../../migrations/1794268800000-RestartJobs.js';
import { DeviceLogons1794528000000 } from '../../migrations/1794528000000-DeviceLogons.js';
import { Hardware1794355200000 } from '../../migrations/1794355200000-Hardware.js';
import { LastBootAt1793750400000 } from '../../migrations/1793750400000-LastBootAt.js';
import { LastLogonUser1793664000000 } from '../../migrations/1793664000000-LastLogonUser.js';
import { PendingRebootSources1794441600000 } from '../../migrations/1794441600000-PendingRebootSources.js';
import { PostRebootPending1789600000000 } from '../../migrations/1789600000000-PostRebootPending.js';
import { RestartAfterInstall1794614400000 } from '../../migrations/1794614400000-RestartAfterInstall.js';
import { SessionLogons1794700800000 } from '../../migrations/1794700800000-SessionLogons.js';
import { LastUpdateScan1794787200000 } from '../../migrations/1794787200000-LastUpdateScan.js';
import { SavedReports1794873600000 } from '../../migrations/1794873600000-SavedReports.js';
import { InstallSuspendBitLocker1794960000000 } from '../../migrations/1794960000000-InstallSuspendBitLocker.js';
import { ALL_ENTITIES } from './entities/index.js';

/**
 * Diese Datei wird von zwei Seiten benutzt: von der TypeORM-CLI (Migrationen)
 * und von der Nest-Anwendung. Die CLI laeuft ohne Nest und damit ohne
 * ConfigModule, deshalb wird `.env` hier selbst eingelesen. In der laufenden
 * Anwendung hat @nestjs/config das bereits getan; ein zweiter Aufruf
 * ueberschreibt nichts, `dotenv` laesst bestehende Werte in Ruhe.
 */
loadDotenv();

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Umgebungsvariable ${name} ist nicht gesetzt.`);
  }
  return value;
}

export const dataSourceOptions: DataSourceOptions = {
  type: 'postgres',
  host: required('DB_HOST'),
  port: Number(process.env.DB_PORT ?? 5432),
  username: required('DB_USER'),
  password: required('DB_PASSWORD'),
  database: required('DB_NAME'),
  ssl: ['1', 'true', 'yes', 'on'].includes((process.env.DB_SSL ?? '').toLowerCase())
    ? { rejectUnauthorized: false }
    : false,

  entities: ALL_ENTITIES,

  /**
   * Migrationen werden namentlich importiert statt ueber ein Glob eingesammelt:
   * Unter ESM ist das Glob-Laden von TypeORM unzuverlaessig.
   *
   * Hier stand einmal, der explizite Import lasse eine vergessene Registrierung
   * "schon beim Kompilieren auffallen". Das ist falsch — eine nicht
   * eingetragene Datei uebersetzt anstandslos, sie wird nur nie ausgefuehrt.
   * Genau das ist passiert: Die Spalte fehlte in Produktion, und die
   * Geraeteabfrage samt Check-in brach ab. Dafuer gibt es jetzt
   * `scripts/check-migrations.mjs`, das im Build laeuft.
   */
  migrations: [
    InitialSchema1788307200000,
    AgentReleaseSize1788480000000,
    AgentDiagnostics1789200000000,
    PostRebootPending1789600000000,
    InstallJobs1793577600000,
    LastLogonUser1793664000000,
    LastBootAt1793750400000,
    Installations1793836800000,
    UserPreferences1793923200000,
    UniqueUpdateEvents1794009600000,
    RemoveStoreApps1794096000000,
    AgentRollouts1794182400000,
    RestartJobs1794268800000,
    Hardware1794355200000,
    PendingRebootSources1794441600000,
    DeviceLogons1794528000000,
    RestartAfterInstall1794614400000,
    SessionLogons1794700800000,
    LastUpdateScan1794787200000,
    SavedReports1794873600000,
    InstallSuspendBitLocker1794960000000,
  ],
  migrationsTableName: 'schema_migrations',

  /**
   * Niemals einschalten. Das Schema kommt ausschliesslich aus den Migrationen —
   * `synchronize` wuerde in Produktion Spalten und damit Daten verwerfen, sobald
   * eine Entity von der Tabelle abweicht.
   */
  synchronize: false,
  migrationsRun: false,

  logging: process.env.NODE_ENV === 'development' ? ['error', 'warn', 'migration'] : ['error'],
};

/** Standardexport fuer die TypeORM-CLI (`-d src/database/data-source.ts`). */
export default new DataSource(dataSourceOptions);
