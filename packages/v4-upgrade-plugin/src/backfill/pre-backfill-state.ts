import { randomUUID } from 'crypto';
import { QueryRunner } from 'typeorm';

import { BackfillTables, json } from './v4_0_order_pricing_backfill_tables';

// The `v4_upgrade_state` rows of the 3.x pre-backfill (Linear OSS-1836): the high-water mark that
// the v4 migration reads, and the lease that keeps two runs from overlapping.

const UPGRADE_STATE_TABLE = 'v4_upgrade_state';
/** The key and value shape that the v4 migration reads. */
export const MARK_KEY = 'orderPricingBackfill';
const LEASE_KEY = 'orderPricingPreBackfillRun';
/** How often a running run renews its lease. */
const LEASE_RENEW_MS = 30 * 1000;

/** The `v4_upgrade_state` table, with the configured prefix and schema. */
export function upgradeStateTable(qr: QueryRunner): string {
    const options = qr.connection.options as { entityPrefix?: string; schema?: string; database?: string };
    return qr.connection.driver.buildTableName(
        `${options.entityPrefix ?? ''}${UPGRADE_STATE_TABLE}`,
        options.schema,
        typeof options.database === 'string' && qr.connection.options.type !== 'postgres'
            ? options.database
            : undefined,
    );
}

async function readRow(
    qr: QueryRunner,
    t: BackfillTables,
    key: string,
): Promise<{ value: unknown } | undefined> {
    const [row] = await qr.query(
        `SELECT ${t.esc('value')} AS ${t.esc('value')} FROM ${t.path(upgradeStateTable(qr))}
         WHERE ${t.esc('key')} = ${t.param(0)}`,
        [key],
    );
    return row;
}

/** The high-water mark of the last completed run, or of a first run that stopped, as an ISO instant. */
export async function readHighWaterMark(qr: QueryRunner, t: BackfillTables): Promise<string | undefined> {
    const row = await readRow(qr, t, MARK_KEY);
    return row ? (json<{ highWaterMark?: string }>(row.value)?.highWaterMark ?? undefined) : undefined;
}

/** The `updatedAt` value of a state row, as the driver binds it. */
function stateUpdatedAt(qr: QueryRunner): unknown {
    const column = qr.connection.getMetadata('V4UpgradeState').findColumnWithPropertyName('updatedAt');
    return column ? qr.connection.driver.preparePersistentValue(new Date(), column) : new Date();
}

/** Sets a state row, inserting it when it doesn't exist. */
export async function writeStateRow(qr: QueryRunner, t: BackfillTables, key: string, value: string | null) {
    const table = t.path(upgradeStateTable(qr));
    const updated = await qr.query(
        `UPDATE ${table} SET ${t.esc('value')} = ${t.param(0)}, ${t.esc('updatedAt')} = ${t.param(1)}
         WHERE ${t.esc('key')} = ${t.param(2)}`,
        [value, stateUpdatedAt(qr), key],
        true,
    );
    if (!updated.affected) {
        await qr.query(
            `INSERT INTO ${table} (${t.esc('key')}, ${t.esc('value')}, ${t.esc('updatedAt')})
             VALUES (${t.param(0)}, ${t.param(1)}, ${t.param(2)})`,
            [key, value, stateUpdatedAt(qr)],
        );
    }
}

/** Records the high-water mark of a run. */
export async function writeHighWaterMark(qr: QueryRunner, t: BackfillTables, mark: string) {
    await writeStateRow(qr, t, MARK_KEY, JSON.stringify({ highWaterMark: mark }));
}

/**
 * The start of a run as an ISO instant, rounded down to the second, minus `marginMs`. It is the
 * database's clock, which stamps `updatedAt`: an UPDATE stamps it with the time its transaction
 * started (Postgres) or with whole seconds (MySQL), and a transaction that started before the run
 * may commit after it reads the order, which the margin covers.
 */
export async function runMark(qr: QueryRunner, t: BackfillTables, marginMs: number): Promise<string> {
    const sql = t.isPostgres
        ? `SELECT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS ${t.esc('now')}`
        : t.isMysql
          ? `SELECT DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%sZ') AS ${t.esc('now')}`
          : `SELECT strftime('%Y-%m-%dT%H:%M:%SZ', 'now') AS ${t.esc('now')}`;
    const [row] = await qr.query(sql);
    return new Date(new Date(String(row.now)).getTime() - marginMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Checks that the database can compare `updatedAt` with a mark: on MySQL, `CONVERT_TZ()` turns
 * the mark into the session's time zone, which needs the time zone tables for a named zone.
 */
export async function assertMarkComparable(qr: QueryRunner, t: BackfillTables) {
    if (!t.isMysql) {
        return;
    }
    const [row] = await qr.query(
        `SELECT CONVERT_TZ('2000-01-01 00:00:00', '+00:00', @@session.time_zone) AS ${t.esc('v')}`,
    );
    if (row?.v == null) {
        throw new Error(
            "The order pricing pre-backfill compares updatedAt in the session's time zone, and MySQL can't " +
                'convert to it (CONVERT_TZ() returned NULL). Load the time zone tables, or set the ' +
                "connection's timezone to an offset such as '+00:00'.",
        );
    }
}

/**
 * A lease on the pre-backfill, so that two runs never overlap: it is claimed with a
 * compare-and-set of the lease row, renewed while the run works, and released at the end. A lease
 * that hasn't been renewed for `staleAfterMs` belongs to a run that died, and can be taken over.
 */
/**
 * Whether the error is a duplicate key: Postgres `23505`, MySQL and MariaDB `ER_DUP_ENTRY`
 * (1062), SQLite `SQLITE_CONSTRAINT` (sql.js reports only the message).
 */
export function isUniqueViolation(e: unknown): boolean {
    const error = e as {
        code?: string;
        errno?: number;
        message?: string;
        driverError?: { code?: string; errno?: number; message?: string };
    };
    const code = error?.driverError?.code ?? error?.code;
    const errno = error?.driverError?.errno ?? error?.errno;
    const message = error?.driverError?.message ?? error?.message ?? '';
    return (
        code === '23505' ||
        code === 'ER_DUP_ENTRY' ||
        errno === 1062 ||
        String(code).startsWith('SQLITE_CONSTRAINT') ||
        /UNIQUE constraint failed/.test(message)
    );
}

export class PreBackfillLease {
    private written: string | null = null;
    private renewedAt = 0;
    private renewing: Promise<void> = Promise.resolve();

    private constructor(
        private qr: QueryRunner,
        private t: BackfillTables,
        private staleAfterMs: number,
    ) {}

    static async claim(qr: QueryRunner, t: BackfillTables, staleAfterMs: number): Promise<PreBackfillLease> {
        const lease = new PreBackfillLease(qr, t, staleAfterMs);
        for (let attempt = 0; attempt < 3; attempt++) {
            if (await lease.tryClaim()) {
                return lease;
            }
        }
        throw lease.heldError();
    }

    private heldError() {
        return new Error(
            'Another order pricing pre-backfill is running on this database. Wait for it to finish, or, if ' +
                `it stopped, for its lease to expire (after ${Math.round(this.staleAfterMs / 1000)} s).`,
        );
    }

    private value() {
        return JSON.stringify({ run: randomUUID(), renewedAt: new Date().toISOString() });
    }

    private async tryClaim(): Promise<boolean> {
        const { qr, t } = this;
        const table = t.path(upgradeStateTable(qr));
        const row = await readRow(qr, t, LEASE_KEY);
        const value = this.value();
        if (!row) {
            try {
                await qr.query(
                    `INSERT INTO ${table} (${t.esc('key')}, ${t.esc('value')}, ${t.esc('updatedAt')})
                     VALUES (${t.param(0)}, ${t.param(1)}, ${t.param(2)})`,
                    [LEASE_KEY, value, stateUpdatedAt(qr)],
                );
            } catch (e) {
                if (isUniqueViolation(e)) {
                    // Another run inserted the row first.
                    return false;
                }
                throw e;
            }
            this.taken(value);
            return true;
        }
        const raw =
            row.value == null ? null : typeof row.value === 'string' ? row.value : JSON.stringify(row.value);
        const held = json<{ renewedAt?: string }>(raw);
        if (held?.renewedAt && new Date(held.renewedAt).getTime() > Date.now() - this.staleAfterMs) {
            throw this.heldError();
        }
        const result = await qr.query(
            `UPDATE ${table} SET ${t.esc('value')} = ${t.param(0)}, ${t.esc('updatedAt')} = ${t.param(1)}
             WHERE ${t.esc('key')} = ${t.param(2)} AND ${
                 raw == null ? `${t.esc('value')} IS NULL` : `${t.esc('value')} = ${t.param(3)}`
             }`,
            raw == null
                ? [value, stateUpdatedAt(qr), LEASE_KEY]
                : [value, stateUpdatedAt(qr), LEASE_KEY, raw],
            true,
        );
        if (result.affected !== 1) {
            return false;
        }
        this.taken(value);
        return true;
    }

    private taken(value: string) {
        this.written = value;
        this.renewedAt = Date.now();
    }

    /** Renews the lease when it's due. Throws when another run has taken it over. */
    renew(): Promise<void> {
        if (Date.now() - this.renewedAt < LEASE_RENEW_MS) {
            return this.renewing;
        }
        this.renewedAt = Date.now();
        this.renewing = this.renewing.then(() => this.compareAndSet(this.value()));
        return this.renewing;
    }

    /** Releases the lease, unless another run has taken it over. */
    async release(): Promise<void> {
        await this.renewing.catch(() => undefined);
        await this.compareAndSet(null).catch(() => undefined);
    }

    private async compareAndSet(value: string | null) {
        const { qr, t } = this;
        const result = await qr.query(
            `UPDATE ${t.path(upgradeStateTable(qr))} SET ${t.esc('value')} = ${t.param(0)}, ${t.esc('updatedAt')} = ${t.param(1)}
             WHERE ${t.esc('key')} = ${t.param(2)} AND ${t.esc('value')} = ${t.param(3)}`,
            [value, stateUpdatedAt(qr), LEASE_KEY, this.written],
            true,
        );
        if (result.affected !== 1) {
            throw new Error('The order pricing pre-backfill lost its lease to another run, and stopped.');
        }
        this.written = value;
    }
}
