import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Haelt fest, wer einen ausstehenden Neustart verlangt (Agent ab 0.11.0).
 *
 * "Neustart ausstehend" setzt der Agent aus mehreren Quellen zusammen: Windows
 * Update selbst und der Wartungsstack (CBS), den auch Windows-Features,
 * Sprachpakete und DISM setzen. Bisher kam nur das Ergebnis an. Null heisst:
 * Der Agent meldet die Quellen noch nicht.
 */
export class PendingRebootSources1794441600000 implements MigrationInterface {
  name = 'PendingRebootSources1794441600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "device_checkins" ADD COLUMN IF NOT EXISTS "pending_reboot_sources" text[]`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN "device_checkins"."pending_reboot_sources" IS ` +
        `'Wer den Neustart verlangt: windowsUpdate, componentServicing; leer ohne, null bei Agents vor 0.11.0.'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "device_checkins" DROP COLUMN IF EXISTS "pending_reboot_sources"`);
  }
}
