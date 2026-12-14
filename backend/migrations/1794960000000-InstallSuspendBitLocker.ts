import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BitLocker fuer den Neustart nach einer Installation aussetzen — je
 * Installation waehlbar. NULL heisst: wie in den Einstellungen (so bleiben
 * Installationen von vor dieser Version beim bisherigen Verhalten).
 */
export class InstallSuspendBitLocker1794960000000 implements MigrationInterface {
  name = 'InstallSuspendBitLocker1794960000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "update_installations" ADD COLUMN IF NOT EXISTS "suspend_bitlocker" boolean`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "update_installations" DROP COLUMN IF EXISTS "suspend_bitlocker"`);
  }
}
