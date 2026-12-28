import type { DataSource, QueryRunner } from 'typeorm';

/**
 * Runs `fn` with a query runner of the given connection, and releases the query runner afterwards,
 * also when `fn` throws.
 */
export async function withQueryRunner<T>(
    connection: DataSource,
    fn: (queryRunner: QueryRunner) => Promise<T>,
): Promise<T> {
    const queryRunner = connection.createQueryRunner();
    try {
        return await fn(queryRunner);
    } finally {
        await queryRunner.release();
    }
}
