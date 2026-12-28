import type { DataSource, QueryRunner } from 'typeorm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { UPGRADE_FAULT_ENV, wrapMigrationRun } from './migration-run-hooks';

/** A connection with two migrations, each running `statements` queries. */
function connectionWithMigrations(statements: number) {
    const ran: string[] = [];
    const migration = (name: string) => ({
        name,
        up: async (runner: QueryRunner) => {
            for (let i = 1; i <= statements; i++) {
                await runner.query(`-- ${name} ${i}`);
            }
        },
        down: () => Promise.resolve(),
    });
    const connection = {
        migrations: [migration('V4Upgrade1Prepare1700000000001'), migration('V4Upgrade2Schema1700000000002')],
    } as unknown as DataSource;
    const queryRunner = {
        query: (sql: string) => {
            ran.push(sql);
            return Promise.resolve([]);
        },
    } as unknown as QueryRunner;
    return { connection, queryRunner, ran };
}

describe('wrapMigrationRun()', () => {
    afterEach(() => {
        delete process.env[UPGRADE_FAULT_ENV];
        vi.restoreAllMocks();
    });

    it('reports to the latest callback only, when the migrations are shared by two connections', async () => {
        // TypeORM 0.3 gives every connection of the process the same instance of a migration class
        const { connection, queryRunner } = connectionWithMigrations(1);
        const first: unknown[] = [];
        const second: unknown[] = [];

        wrapMigrationRun(connection, event => first.push(event));
        wrapMigrationRun(connection, event => second.push(event));
        await connection.migrations[0].up(queryRunner);
        expect(first).toEqual([]);
        expect(second).toHaveLength(2);

        wrapMigrationRun(connection);
        await connection.migrations[0].up(queryRunner);
        expect(second).toHaveLength(2);
    });

    it('reports when each migration starts and is done', async () => {
        const { connection, queryRunner } = connectionWithMigrations(1);
        const events: unknown[] = [];

        wrapMigrationRun(connection, event => events.push(event));
        for (const migration of connection.migrations) {
            await migration.up(queryRunner);
        }

        expect(events).toEqual([
            { migration: 'V4Upgrade1Prepare1700000000001', state: 'started' },
            { migration: 'V4Upgrade1Prepare1700000000001', state: 'done' },
            { migration: 'V4Upgrade2Schema1700000000002', state: 'started' },
            { migration: 'V4Upgrade2Schema1700000000002', state: 'done' },
        ]);
    });

    it('kills the process after the given statement of the named migration', async () => {
        const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
        process.env[UPGRADE_FAULT_ENV] = '2-schema:2';
        const { connection, queryRunner, ran } = connectionWithMigrations(3);

        wrapMigrationRun(connection);
        await connection.migrations[0].up(queryRunner);
        // The run never ends: the process is gone
        void connection.migrations[1].up(queryRunner);
        await new Promise(resolve => setTimeout(resolve, 10));

        expect(kill).toHaveBeenCalledWith(process.pid, 'SIGKILL');
        expect(ran).toEqual([
            '-- V4Upgrade1Prepare1700000000001 1',
            '-- V4Upgrade1Prepare1700000000001 2',
            '-- V4Upgrade1Prepare1700000000001 3',
            '-- V4Upgrade2Schema1700000000002 1',
            '-- V4Upgrade2Schema1700000000002 2',
        ]);
    });

    it('rejects a fault which does not name a migration and a statement', () => {
        process.env[UPGRADE_FAULT_ENV] = '2-schema';
        const { connection } = connectionWithMigrations(1);

        expect(() => wrapMigrationRun(connection)).toThrow(`${UPGRADE_FAULT_ENV} must be`);
    });
});
