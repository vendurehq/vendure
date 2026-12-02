/* eslint-disable no-console */
import { QueryRunner } from 'typeorm';

import {
    findStoreMirrorDrift,
    formatStoreMirrorDrift,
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
 * Vendure v4 refuses to start while a Channel's rows are missing or differ from it. The helper
 * can be run again: it only writes what differs.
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
 * With `synchronize` there is no migration to call the helper from, so the rows are written here
 * instead. Otherwise any difference is an error, which names the helper to call. Orphaned rows
 * are only logged.
 *
 * @internal
 */
export async function ensureStoreMirrorInSync(
    queryRunner: QueryRunner,
    options: { synchronize: boolean; warn: (message: string) => void },
): Promise<void> {
    const drift = await findStoreMirrorDrift(queryRunner.manager);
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
    if (options.synchronize) {
        await writeStoreMirror(queryRunner.manager);
        return;
    }
    throw new Error(
        'The Stores, Markets and SalesChannels do not match the Channels:\n' +
            formatStoreMirrorDrift(outOfSync) +
            '\nCall migrateChannelsToStores() from a migration. See ' +
            'https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/database-migration',
    );
}
