import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Neustart nach einer Installation, ohne dass ihn jemand von Hand anfordert.
 *
 * - Die Installation merkt sich, ob danach neu gestartet werden soll.
 * - Meldet ein Geraet, dass ein installiertes Update einen Neustart braucht,
 *   entsteht ein Neustart-Auftrag. Die Auftraege einer Installation teilen
 *   sich eine Anforderung; sie verweist auf die Installation.
 * - Der Installationsauftrag haelt fest, welcher Neustart ihn abschliesst
 *   oder warum keiner angefordert wurde.
 * - `needed_since`: Ab hier zaehlt ein Systemstart als erledigter Neustart.
 *   Bei einem automatischen der Beginn der Installation — so ist der Auftrag
 *   auch dann erledigt, wenn das Geraet neu startet, bevor er es erreicht.
 */
export class RestartAfterInstall1794614400000 implements MigrationInterface {
  name = 'RestartAfterInstall1794614400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "update_installations" ADD COLUMN IF NOT EXISTS "restart_after" boolean NOT NULL DEFAULT false`,
    );

    await queryRunner.query(
      `ALTER TABLE "restart_requests" ADD COLUMN IF NOT EXISTS "installation_id" uuid
         REFERENCES "update_installations" ("id") ON DELETE SET NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "idx_restart_requests_installation"
         ON "restart_requests" ("installation_id") WHERE "installation_id" IS NOT NULL`,
    );

    await queryRunner.query(`ALTER TABLE "restart_jobs" ADD COLUMN IF NOT EXISTS "needed_since" timestamptz`);

    await queryRunner.query(
      `ALTER TABLE "update_install_jobs" ADD COLUMN IF NOT EXISTS "restart_job_id" uuid
         REFERENCES "restart_jobs" ("id") ON DELETE SET NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "update_install_jobs" ADD COLUMN IF NOT EXISTS "restart_skipped" text
         CHECK ("restart_skipped" IN ('server', 'agentTooOld', 'notEligible'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "update_install_jobs" DROP COLUMN IF EXISTS "restart_skipped"`);
    await queryRunner.query(`ALTER TABLE "update_install_jobs" DROP COLUMN IF EXISTS "restart_job_id"`);
    await queryRunner.query(`ALTER TABLE "restart_jobs" DROP COLUMN IF EXISTS "needed_since"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_restart_requests_installation"`);
    await queryRunner.query(`ALTER TABLE "restart_requests" DROP COLUMN IF EXISTS "installation_id"`);
    await queryRunner.query(`ALTER TABLE "update_installations" DROP COLUMN IF EXISTS "restart_after"`);
  }
}
