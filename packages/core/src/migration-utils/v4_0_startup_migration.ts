import { QueryRunner } from 'typeorm';

import { isWriteConflict } from '../service/helpers/store-mirror/store-mirror';

/**
 * Runs a data migration on startup, when synchronize is enabled and there is no migration to call
 * it from, in a transaction of its own.
 *
 * The server and the worker bootstrap at the same time. The process which writes second fails on a
 * duplicate key, or on MySQL and MariaDB is picked as a deadlock victim, possibly before the other
 * has committed. It then checks again with `isPending`, and runs again if work is left.
 *
 * @internal
 */
export async function runStartupDataMigration<T>(
    queryRunner: QueryRunner,
    migrate: () => Promise<T>,
    isPending: () => Promise<boolean>,
): Promise<T | undefined> {
    const maxAttempts = 3;
    for (let attempt = 1; ; attempt++) {
        await queryRunner.startTransaction();
        try {
            const result = await migrate();
            await queryRunner.commitTransaction();
            return result;
        } catch (e: unknown) {
            await queryRunner.rollbackTransaction();
            if (!(await isPending())) {
                return;
            }
            if (!isWriteConflict(e) || attempt >= maxAttempts) {
                throw e;
            }
        }
    }
}
