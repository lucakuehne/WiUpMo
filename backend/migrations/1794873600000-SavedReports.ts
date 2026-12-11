import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Gespeicherte Auswertungen aus dem Baukasten. Die Beschreibung steht als
 * jsonb — Datenquelle, Spalten, Kennzahlen, Filter, Sortierung, Diagramm —
 * und wird bei jedem Ausfuehren gegen die Felder der Quelle geprueft. Ein
 * Feld, das es in einer spaeteren Version nicht mehr gibt, faellt so als
 * Meldung auf statt als falsches Ergebnis.
 *
 * Alle sehen alle; aendern und loeschen darf, wer angelegt hat
 * (`created_by`). Die vorbereiteten Auswertungen stehen im Code.
 */
export class SavedReports1794873600000 implements MigrationInterface {
  name = 'SavedReports1794873600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "saved_reports" (
        "id"          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name"        text NOT NULL,
        "description" text,
        "definition"  jsonb NOT NULL,
        "created_by"  text NOT NULL,
        "created_at"  timestamptz NOT NULL DEFAULT now(),
        "updated_at"  timestamptz NOT NULL DEFAULT now()
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "saved_reports"`);
  }
}
