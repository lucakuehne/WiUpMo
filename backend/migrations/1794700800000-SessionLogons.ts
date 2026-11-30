import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Anmeldungen neu aufbauen und festhalten, wer gerade angemeldet ist
 * (Agent 0.11.1).
 *
 * 0.11.0 las Anmeldungen allein aus Ereignis 4624. Windows schreibt das auch
 * beim Entsperren — mit Anmeldetyp 2 oder 11, nicht von einer Anmeldung zu
 * unterscheiden. Es standen deshalb Dutzende "Anmeldungen" am Tag da. Ab 0.11.1
 * zaehlt nur eine neue Sitzung (Ereignis 21 der Sitzungsverwaltung). Was 0.11.0
 * gemeldet hat, wird hier verworfen; 0.11.1 liest die Protokolle noch einmal
 * von vorn und baut den Verlauf neu auf.
 *
 * Dazu, wie die Hardware, der aktuelle Stand am Geraet: die Sitzungen mit
 * angemeldetem Benutzer, wie `query user` sie zeigt, und wann sie gemeldet
 * wurden.
 */
export class SessionLogons1794700800000 implements MigrationInterface {
  name = 'SessionLogons1794700800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "device_logons"`);

    await queryRunner.query(`ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "sessions" jsonb`);
    await queryRunner.query(`ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "sessions_reported_at" timestamptz`);
    await queryRunner.query(
      `COMMENT ON COLUMN "devices"."sessions" IS ` +
        `'Wer laut Agent (ab 0.11.1) gerade angemeldet ist: Sitzung, Konto, Art, Zustand, gesperrt, Anmeldung, letzte Eingabe.'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "devices" DROP COLUMN IF EXISTS "sessions_reported_at"`);
    await queryRunner.query(`ALTER TABLE "devices" DROP COLUMN IF EXISTS "sessions"`);
  }
}
