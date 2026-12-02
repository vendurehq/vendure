/* eslint-disable no-console */
import { QueryRunner } from 'typeorm';

import {
    findStoreMirrorDrift,
    formatStoreMirrorDrift,
    isStoreMirrorEmpty,
    StoreMirrorDrift,
    writeStoreMirror,
} from '../service/helpers/store-mirror/store-mirror';

export { StoreMirrorDrift };

/**
 * @description
 * The result of {@link migrateChannelsToStores}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface ChannelsToStoresMigrationResult {
    /** The number of Store, Market and SalesChannel rows inserted. */
    created: number;
    /** The number of existing Store, Market and SalesChannel rows whose mirrored columns were set. */
    updated: number;
    /** Mirror rows whose Channel no longer exists. They are left in place. */
    orphaned: StoreMirrorDrift[];
}

/**
 * @description
 * v4.0 data migration for the Store, Market, SalesChannel and CustomerPool entities.
 *
 * In v4, a Channel's jobs are split between a Store (the order book, team and merchandising), a
 * Market (the region, currency, languages and tax settings) and a SalesChannel (the storefront
 * token). Until the Channel entity is removed, Vendure keeps one Store, one Market and one
 * SalesChannel per Channel, each with the Channel's primary key, and every Store on one default
 * CustomerPool. This helper writes those rows for the Channels of an existing database. It
 * inserts the missing ones and sets the mirrored columns of the existing ones from their Channel.
 *
 * Call it from your v4 migration, after the generated statements, which create the tables, and
 * after the other data-migration helpers, which set Channel values that it copies (such as
 * `trackInventory`).
 *
 * Vendure v4 refuses to start until it has run, unless `synchronize` is enabled. Writing the rows
 * of every Channel for the first time belongs in a migration that you review and run once, not in
 * every server and worker as it boots. After that, Vendure writes any rows which are missing or
 * differ from their Channel on startup, and logs a warning. The helper can be run again: it only
 * writes what differs.
 *
 * @example
 * ```ts
 * import { migrateChannelsToStores } from '\@vendure/core';
 *
 * export class V4Migration implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         // ... the generated statements
 *         await migrateChannelsToStores(queryRunner);
 *     }
 * }
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migrateChannelsToStores(
    queryRunner: QueryRunner,
): Promise<ChannelsToStoresMigrationResult> {
    const { created, updated } = await writeStoreMirror(queryRunner.manager);
    const orphaned = (await findStoreMirrorDrift(queryRunner.manager)).filter(d => d.kind === 'orphaned');
    console.log(`[v4 stores] Wrote ${created} and updated ${updated} Store, Market and SalesChannel row(s).`);
    if (orphaned.length) {
        console.log(
            `[v4 stores] These rows have no Channel and were left in place:\n${formatStoreMirrorDrift(orphaned)}`,
        );
    }
    return { created, updated, orphaned };
}

/**
 * Checks that every Channel has its Store, Market and SalesChannel, with the Channel's values.
 *
 * - If no Store exists yet, the helper has never run. Without `synchronize` that is an error,
 *   which names the helper to call: mirroring every Channel for the first time belongs in a
 *   reviewed migration, not in every server and worker as it boots. With `synchronize` there is
 *   no migration to call it from, so the rows are written here instead.
 * - Missing or different rows of individual Channels are written, and logged as a warning which
 *   lists the Channels. They are expected during a rolling deployment, where v3 servers still
 *   write Channels, and when code writes a Channel without the ChannelService.
 * - Rows without a Channel are only logged.
 *
 * The rows are written in one transaction. The server and the worker may start at the same time
 * and both write the same rows: the one which loses gets a unique violation or a write conflict,
 * re-checks, and writes again only if the other has not written everything.
 *
 * @internal
 */
export async function ensureStoreMirrorInSync(
    queryRunner: QueryRunner,
    options: { synchronize: boolean; warn: (message: string) => void },
): Promise<void> {
    const manager = queryRunner.manager;
    const drift = await findStoreMirrorDrift(manager);
    const orphaned = drift.filter(d => d.kind === 'orphaned');
    const outOfSync = drift.filter(d => d.kind !== 'orphaned');
    if (orphaned.length) {
        options.warn(
            `These Store, Market or SalesChannel rows have no Channel:\n${formatStoreMirrorDrift(orphaned)}`,
        );
    }
    if (!outOfSync.length) {
        return;
    }
    if ((await isStoreMirrorEmpty(manager)) && !options.synchronize) {
        throw new Error(
            'No Stores, Markets or SalesChannels have been written for the Channels yet. Call ' +
                'migrateChannelsToStores() from a migration. See ' +
                'https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/database-migration#stores-markets-and-saleschannels',
        );
    }
    const channelIds = unique(outOfSync.map(d => String(d.id)));
    const write = () =>
        queryRunner.connection.transaction(transactionManager => writeStoreMirror(transactionManager));
    try {
        await write();
    } catch (e) {
        if (!isWriteConflict(e)) {
            throw e;
        }
        // Another process wrote the same rows first. Its rows are committed now, so writing again
        // only fills in what it did not write, if anything.
        const remaining = (await findStoreMirrorDrift(manager)).filter(d => d.kind !== 'orphaned');
        if (remaining.length) {
            try {
                await write();
            } catch (retryError) {
                const stillOutOfSync = (await findStoreMirrorDrift(manager)).filter(
                    d => d.kind !== 'orphaned',
                );
                const failedIds = unique(stillOutOfSync.map(d => String(d.id)));
                throw new Error(
                    `Could not write the Store, Market or SalesChannel of Channel(s) ${failedIds.join(', ')}: ` +
                        `${retryError instanceof Error ? retryError.message : String(retryError)}\n` +
                        formatStoreMirrorDrift(stillOutOfSync),
                );
            }
        }
    }
    options.warn(
        `Wrote the Store, Market or SalesChannel of Channel(s) ${channelIds.join(', ')}, which were ` +
            `missing or differed from the Channel:\n${formatStoreMirrorDrift(outOfSync)}`,
    );
}

function unique<T>(values: T[]): T[] {
    return Array.from(new Set(values));
}

/**
 * The errors with which a database rejects a transaction which raced another one writing the same
 * rows: a unique violation (Postgres, MySQL and MariaDB, SQLite), a deadlock (Postgres, MySQL and
 * MariaDB), and MariaDB's "Record has changed since last read" under snapshot isolation.
 */
function isWriteConflict(e: unknown): boolean {
    const error = e as { message?: string; driverError?: unknown };
    const driverError = (error?.driverError ?? error) as { code?: string; errno?: number };
    return (
        ['23505', '40P01', '40001', 'ER_DUP_ENTRY', 'ER_LOCK_DEADLOCK', 'ER_CHECKREAD'].includes(
            driverError?.code ?? '',
        ) ||
        [1062, 1213, 1020].includes(driverError?.errno ?? 0) ||
        /UNIQUE constraint failed|duplicate key/i.test(error?.message ?? '')
    );
}
