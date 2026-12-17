/* eslint-disable no-console */
import { QueryRunner } from 'typeorm';

import { CustomerPool } from '../entity/customer-pool/customer-pool.entity';
import { Market } from '../entity/market/market.entity';
import { SalesChannel } from '../entity/sales-channel/sales-channel.entity';
import { Store } from '../entity/store/store.entity';
import { isWriteConflict } from '../service/helpers/utils/is-write-conflict';

import { qualifiedTableName } from './migration-sql';
import {
    DeletedStoreMirrorOrphan,
    findStoreMirrorDrift,
    formatDeletedOrphans,
    formatStoreMirrorDrift,
    isStoreMirrorEmpty,
    StoreMirrorDrift,
    writeStoreMirror,
} from './store-mirror';

export { DeletedStoreMirrorOrphan, StoreMirrorDrift };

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
    /**
     * Rows without a Channel which held the code or token of a Channel, and were deleted so that
     * the Channel's own rows could be written. They are also logged.
     */
    deletedOrphans: DeletedStoreMirrorOrphan[];
    /** The other rows whose Channel no longer exists. They are left in place. */
    orphaned: StoreMirrorDrift[];
    /**
     * The v3 Product and Collection assignments of the Channels whose Store was created, which
     * were copied to `product_store` and `collection_store`, if the v3 tables still exist.
     */
    catalogAssignmentsCopied: { products: number; collections: number };
    /**
     * The base PriceLists created for the Stores, one per currency of each Channel, and those whose
     * `pricesIncludeTax` was set from their Channel.
     */
    basePriceLists: { created: number; updated: number };
}

/**
 * @description
 * Options of {@link migrateChannelsToStores}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface ChannelsToStoresMigrationOptions {
    /**
     * Receives the messages of the helper: what it wrote, and the rows without a Channel. By default
     * they are written to the console.
     */
    log?: { info: (message: string) => void; warn: (message: string) => void };
}

const defaultLog: Required<ChannelsToStoresMigrationOptions>['log'] = {
    info: message => console.log(`[v4 stores] ${message}`),
    warn: message => console.log(`[v4 stores] ${message}`),
};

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
 * Rows without a Channel which hold the code or token of a Channel are deleted and logged. Other
 * rows without a Channel are logged and left in place.
 *
 * Each Store also gets a base {@link PriceList} for each currency of its Channel (the default
 * currency and the available ones): public, owned by the Store, with priority 0 and the Channel's
 * `pricesIncludeTax`. The Channel's prices are moved into these lists by a later helper.
 *
 * When it creates the Store of a Channel and the v3 `product_channels_channel` and
 * `collection_channels_channel` tables exist, it copies that Channel's rows of those tables to
 * `product_store` and `collection_store`. Vendure does the same whenever it writes a missing Store
 * later, on startup or when a Channel is saved, so the assignments of a Channel which a v3 server
 * creates during a rolling deployment are copied too.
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
    options: ChannelsToStoresMigrationOptions = {},
): Promise<ChannelsToStoresMigrationResult> {
    const log = options.log ?? defaultLog;
    const { created, updated, deletedOrphans, catalogAssignmentsCopied, basePriceLists } =
        await writeStoreMirror(queryRunner.manager, undefined, { warn: log.warn, info: log.info });
    const orphaned = (await findStoreMirrorDrift(queryRunner.manager)).filter(d => d.kind === 'orphaned');
    log.info(`Wrote ${created} and updated ${updated} Store, Market and SalesChannel row(s).`);
    if (basePriceLists.created || basePriceLists.updated) {
        log.info(
            `Created ${basePriceLists.created} and updated ${basePriceLists.updated} base PriceList(s) of the Stores.`,
        );
    }
    if (orphaned.length) {
        log.warn(`These rows have no Channel and were left in place:\n${formatStoreMirrorDrift(orphaned)}`);
    }
    return { created, updated, deletedOrphans, orphaned, catalogAssignmentsCopied, basePriceLists };
}

/**
 * Checks that the Channels of a v3 database have their Stores, Markets and SalesChannels.
 *
 * - Without a `channel` table there is nothing to check: the database was created by v4, or the
 *   v3 tables have been removed.
 * - If no Store exists yet, `migrateChannelsToStores()` has never run. Without `synchronize` that
 *   is an error, which names the helper to call: mirroring every Channel for the first time
 *   belongs in a reviewed migration, not in every server and worker as it boots. With
 *   `synchronize` there is no migration to call it from, so the rows are written here instead.
 * - A Channel without a Store was created by a v3 server during a rolling deployment. Its Store,
 *   Market and SalesChannel are written, and its v3 Product and Collection assignments copied,
 *   with a warning. Stores which differ from their Channels, or have none, are left as they are:
 *   v4 edits and creates Stores without Channels.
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
    const missingTables = await findMissingTables(queryRunner);
    if (missingTables.length) {
        throw new Error(
            `The table(s) ${missingTables.join(', ')} of the Store, Market, SalesChannel and ` +
                'CustomerPool entities do not exist. Generate and run the v4 migration, which ' +
                'creates them and calls migrateChannelsToStores(). See ' +
                'https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/database-migration#stores-markets-and-saleschannels',
        );
    }
    const manager = queryRunner.manager;
    if (!(await queryRunner.hasTable(qualifiedTableName(manager, 'channel')))) {
        return;
    }
    const firstRun = await isStoreMirrorEmpty(manager);
    if (firstRun && !options.synchronize) {
        throw new Error(
            'No Stores, Markets or SalesChannels have been written for the Channels yet. Call ' +
                'migrateChannelsToStores() from a migration. See ' +
                'https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/database-migration#stores-markets-and-saleschannels',
        );
    }
    const findChannelsWithoutStore = async () =>
        unique(
            (await findStoreMirrorDrift(manager))
                .filter(d => d.entity === 'Store' && d.kind === 'missing')
                .map(d => String(d.id)),
        );
    const channelIds = firstRun ? undefined : await findChannelsWithoutStore();
    if (channelIds && !channelIds.length) {
        return;
    }
    // The warning about deleted orphans is held back until the transaction has committed, so that
    // a rolled-back attempt reports nothing.
    let deletedOrphans: DeletedStoreMirrorOrphan[] = [];
    let copied = { products: 0, collections: 0 };
    const write = async (ids: string[] | undefined) => {
        const result = await queryRunner.connection.transaction(transactionManager =>
            writeStoreMirror(transactionManager, ids, { warn: () => undefined, info: () => undefined }),
        );
        deletedOrphans = result.deletedOrphans;
        copied = result.catalogAssignmentsCopied;
    };
    try {
        await write(channelIds);
    } catch (e) {
        if (!isWriteConflict(e)) {
            throw e;
        }
        // Another process wrote the same rows first. Its rows are committed now, so writing again
        // only fills in what it did not write, if anything.
        const remaining = await findChannelsWithoutStore();
        if (remaining.length) {
            try {
                await write(remaining);
            } catch (retryError) {
                throw new Error(
                    `Could not write the Store, Market or SalesChannel of Channel(s) ` +
                        `${(await findChannelsWithoutStore()).join(', ')}: ` +
                        `${retryError instanceof Error ? retryError.message : String(retryError)}`,
                );
            }
        }
    }
    if (deletedOrphans.length) {
        options.warn(formatDeletedOrphans(deletedOrphans));
    }
    options.warn(
        (channelIds
            ? `Wrote the Store, Market and SalesChannel of Channel(s) ${channelIds.join(', ')}, which ` +
              'had none. A v3 server created them.'
            : 'Wrote the Stores, Markets and SalesChannels of the Channels (synchronize is enabled).') +
            (copied.products || copied.collections
                ? `\nCopied ${copied.products} Product and ${copied.collections} Collection assignment(s) ` +
                  'of those Channels from the v3 tables to their new Stores.'
                : ''),
    );
}

async function findMissingTables(queryRunner: QueryRunner): Promise<string[]> {
    const missing: string[] = [];
    for (const entity of [Store, CustomerPool, Market, SalesChannel]) {
        const { tablePath } = queryRunner.connection.getMetadata(entity);
        if (!(await queryRunner.hasTable(tablePath))) {
            missing.push(tablePath);
        }
    }
    return missing;
}

function unique<T>(values: T[]): T[] {
    return Array.from(new Set(values));
}
