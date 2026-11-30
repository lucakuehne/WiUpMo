import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Anmeldungen an den Geraeten, wie sie der Agent ab 0.11.0 aus dem
 * Sicherheitsprotokoll liest: wer, wann, an der Konsole oder per
 * Remotedesktop.
 *
 * Eine Zeile je Anmeldung. Der Schluessel aus Geraet, Konto und Zeitpunkt
 * faengt doppelt Gemeldetes ab — etwa wenn ein neu installierter Agent das
 * Protokoll noch einmal von vorn liest. Aufbewahrt wird so lange wie die
 * Check-ins.
 */
export class DeviceLogons1794528000000 implements MigrationInterface {
  name = 'DeviceLogons1794528000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "device_logons" (
        "id"          bigserial PRIMARY KEY,
        "device_id"   uuid NOT NULL REFERENCES "devices" ("id") ON DELETE CASCADE,
        "user_name"   text NOT NULL,
        "user_sid"    text NOT NULL,
        "kind"        text NOT NULL,
        "occurred_at" timestamptz NOT NULL,
        "reported_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_device_logons_unique" ON "device_logons" ("device_id", "user_sid", "occurred_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_device_logons_device" ON "device_logons" ("device_id", "occurred_at" DESC)`,
    );
    await queryRunner.query(`CREATE INDEX "idx_device_logons_occurred" ON "device_logons" ("occurred_at")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "device_logons"`);
  }
}
