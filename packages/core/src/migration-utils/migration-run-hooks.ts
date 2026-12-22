import type { DataSource, MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The environment variable of the fault hook: `<migration>:<n>` kills the process once the
 * migration whose name contains `<migration>` has run `n` statements. `<migration>` is compared
 * without case and without characters other than letters and digits, so `2-schema` names
 * `V4Upgrade2Schema1700000000002`. With `n` = 0 it kills the process when the migration starts.
 *
 * It exists for the tests of `vendure migrate upgrade run`, which resume an upgrade that stopped
 * part way, and it is honoured only in a process that Vitest started (`VITEST` is set).
 *
 * @internal
 */
export const UPGRADE_FAULT_ENV = 'VENDURE_UPGRADE_FAULT';

/** Where a migration is in a run of {@link wrapMigrationRun}. */
export type MigrationRunEvent = { migration: string; state: 'started' | 'done' };

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The fault of {@link UPGRADE_FAULT_ENV}, when it is set in a test process. */
function readFault(): { migration: string; statements: number } | undefined {
    const value = process.env[UPGRADE_FAULT_ENV];
    if (!value || !process.env.VITEST) {
        return;
    }
    const match = /^(.+):(\d+)$/.exec(value);
    if (!match) {
        throw new Error(`${UPGRADE_FAULT_ENV} must be "<migration>:<statements>", but is "${value}"`);
    }
    return { migration: normalize(match[1]), statements: Number(match[2]) };
}

/** Holds the `up()` a migration had before {@link wrapMigrationRun} wrapped it. */
const ORIGINAL_UP = Symbol('vendure.originalMigrationUp');

type WrappableMigration = MigrationInterface & { [ORIGINAL_UP]?: MigrationInterface['up'] };

const wrappable = (connection: DataSource) => connection.migrations as WrappableMigration[];

/**
 * Wraps the `up()` of each migration of the connection: it reports when the migration starts and
 * when it is done, and applies the fault of {@link UPGRADE_FAULT_ENV}. It changes nothing when
 * neither is used.
 *
 * TypeORM 0.3 hands out one instance of each migration class, shared by every connection of the
 * process, so a wrapper of an earlier run would still be in place and report to its callback. Each
 * call wraps the original `up()`, not the one of an earlier call. Two runs at the same time on
 * the same instances are not supported: the later call replaces the callback of the earlier one.
 *
 * @internal
 */
export function wrapMigrationRun(connection: DataSource, onMigration?: (event: MigrationRunEvent) => void) {
    const fault = readFault();
    for (const migration of wrappable(connection)) {
        const original = migration[ORIGINAL_UP];
        if (original) {
            migration.up = original;
        }
    }
    if (!onMigration && !fault) {
        return;
    }
    for (const migration of wrappable(connection)) {
        const name = migration.name ?? migration.constructor.name;
        migration[ORIGINAL_UP] = migration.up;
        const up = migration.up.bind(migration);
        const faulty = fault && normalize(name).includes(fault.migration) ? fault : undefined;
        migration.up = async (queryRunner: QueryRunner) => {
            onMigration?.({ migration: name, state: 'started' });
            if (faulty) {
                await withFault(queryRunner, faulty.statements, () => up(queryRunner));
            } else {
                await up(queryRunner);
            }
            onMigration?.({ migration: name, state: 'done' });
        };
    }
}

/**
 * Runs `work`, and kills the process once `statements` statements of the query runner have
 * completed, as a crash or a lost connection would stop it: the transaction of the migration is
 * neither committed nor rolled back by the process.
 */
async function withFault(
    queryRunner: QueryRunner,
    statements: number,
    work: () => Promise<void>,
): Promise<void> {
    const kill = (): Promise<never> => {
        process.kill(process.pid, 'SIGKILL');
        // The signal ends the process. Nothing after it may run.
        return new Promise<never>(() => undefined);
    };
    if (statements === 0) {
        return kill();
    }
    const query = queryRunner.query.bind(queryRunner);
    let ran = 0;
    queryRunner.query = (async (...args: Parameters<QueryRunner['query']>) => {
        const result = await query(...args);
        ran++;
        return ran >= statements ? kill() : result;
    }) as QueryRunner['query'];
    try {
        await work();
    } finally {
        queryRunner.query = query;
    }
}
