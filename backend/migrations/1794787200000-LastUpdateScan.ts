import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Wann ein Geraet zuletzt Update-Daten geliefert hat, also erfolgreich nach
 * Updates gesucht hat.
 *
 * Daran erkennt die Stoerungsliste, dass sich eine gescheiterte Update-Suche
 * von selbst erledigt hat: Kam danach wieder eine Liste, war es ein
 * voruebergehender Zustand — typisch nach dem Start, bevor das VPN steht.
 *
 * Nachgetragen aus dem juengsten Zustand je Geraet. Der ist nur so aktuell wie
 * das letzte Update, das im Snapshot vorkam; ab jetzt setzt jeder Check-in mit
 * Update-Daten den Wert genau.
 */
export class LastUpdateScan1794787200000 implements MigrationInterface {
  name = 'LastUpdateScan1794787200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "last_update_scan_at" timestamptz`);
    await queryRunner.query(`
      UPDATE "devices" d
         SET "last_update_scan_at" = s.last_reported_at
        FROM (SELECT device_id, max(last_reported_at) AS last_reported_at
                FROM "device_update_states" GROUP BY device_id) s
       WHERE s.device_id = d.id
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "devices" DROP COLUMN IF EXISTS "last_update_scan_at"`);
  }
}
