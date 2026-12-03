import { QueryRunner } from 'typeorm';

import { Logger } from '../config/logger/vendure-logger';
import { isWriteConflict } from '../service/helpers/store-mirror/store-mirror';

import { qualifiedTableName } from './v4_0_role_assignments';
import {
    CatalogEntity,
    catalogAssignmentTables,
    catalogEntities,
    copyLegacyRows,
    findMissingRows,
    findRowsWithoutStore,
    hasRows,
    needsCopy,
} from './v4_0_stores_catalog_rows';
import { migrateChannelsToStores } from './v4_0_stores_mirror';

/**
 * @description
 * The result of {@link migrateCatalogAssignmentsToStores}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface CatalogAssignmentsMigrationResult {
    /** The number of `product_store` rows written. */
    products: number;
    /** The number of `collection_store` rows written. */
    collections: number;
    /**
     * The number of v3 rows which were not copied because their Channel has no Store, such as one
     * which a v3 server created after `migrateChannelsToStores()` ran.
     */
    skipped: number;
    /** The ids of the Channels whose rows were skipped. */
    skippedChannelIds: string[];
}

/**
 * @description
 * Options of {@link migrateCatalogAssignmentsToStores} and {@link removeLegacyCatalogAssignmentTables}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface CatalogAssignmentsMigrationOptions {
    /**
     * Receives the messages of the helper: what it copied, and what it skipped or did not apply.
     * By default they go to the Vendure Logger, as info and warnings.
     */
    log?: { info: (message: string) => void; warn: (message: string) => void };
}

const defaultLog: Required<CatalogAssignmentsMigrationOptions>['log'] = {
    info: message => Logger.info(message),
    warn: message => Logger.warn(message),
};

/**
 * @description
 * v4.0 data migration for the assignments of Products and Collections.
 *
 * In v4, Products and Collections are assigned to Stores rather than Channels. Their assignments
 * move from the v3 `product_channels_channel` and `collection_channels_channel` tables to the
 * `product_store` and `collection_store` tables, whose rows refer to the Store. Each Channel has
 * a Store with the Channel's id, so every row keeps its ids.
 *
 * {@link migrateChannelsToStores} copies the rows of each Channel whose Store it creates, so on a
 * normal upgrade, where no Channel has a Store yet, it copies them all and this helper finds
 * nothing left to copy. This helper copies the rows of Channels which already had a Store, as in a
 * database which was started with `synchronize` before the migration, or one where the helper is
 * run again. It copies the rows which are not in the new tables yet, with any other column that
 * both tables have, and needs the Stores, so call it after `migrateChannelsToStores()`. It
 * leaves the v3 tables in place for v3 servers, and can be run again. A second run copies every
 * row which the v4 tables lack, so it also restores the assignments which v4 servers removed in
 * between. Rows of a Channel which has no Store are skipped: they are counted in the result and
 * logged with the Channel ids. They are copied when Vendure writes the Channel's Store, which
 * happens on startup, when the Channel is saved, or when `migrateChannelsToStores()` runs again.
 *
 * Once no v3 server is running, drop the v3 tables with {@link removeLegacyCatalogAssignmentTables}.
 *
 * @example
 * ```ts
 * import { migrateCatalogAssignmentsToStores, migrateChannelsToStores } from '\@vendure/core';
 *
 * export class V4Migration implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         // ... the generated statements
 *         await migrateChannelsToStores(queryRunner);
 *         await migrateCatalogAssignmentsToStores(queryRunner);
 *     }
 * }
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migrateCatalogAssignmentsToStores(
    queryRunner: QueryRunner,
    options: CatalogAssignmentsMigrationOptions = {},
): Promise<CatalogAssignmentsMigrationResult> {
    const log = options.log ?? defaultLog;
    const products = await copyLegacyRows(queryRunner, catalogAssignmentTables.product);
    const collections = await copyLegacyRows(queryRunner, catalogAssignmentTables.collection);
    const skippedRows = [
        ...(await findRowsWithoutStore(queryRunner, catalogAssignmentTables.product)),
        ...(await findRowsWithoutStore(queryRunner, catalogAssignmentTables.collection)),
    ];
    const skipped = skippedRows.reduce((total, row) => total + row.count, 0);
    const skippedChannelIds = Array.from(new Set(skippedRows.map(row => row.channelId))).sort();
    log.info(
        products.copied || collections.copied
            ? `Copied ${products.copied} Product and ${collections.copied} Collection assignment(s) to their Stores.`
            : 'No Product or Collection assignments were left to copy. migrateChannelsToStores() copies ' +
                  'the assignments of each Channel whose Store it writes.',
    );
    if (skipped) {
        log.warn(
            `Skipped ${skipped} Product or Collection assignment(s) of Channel(s) ${skippedChannelIds.join(', ')}, ` +
                'which have no Store. They are copied when the Store of the Channel is written: on startup, ' +
                'when the Channel is saved, or by migrateChannelsToStores().',
        );
    }
    return { products: products.copied, collections: collections.copied, skipped, skippedChannelIds };
}

/**
 * @description
 * The result of {@link removeLegacyCatalogAssignmentTables}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface LegacyCatalogAssignmentRemovalResult {
    /** The number of `product_store` rows written, for Channels which had no Store before. */
    products: number;
    /** The number of `collection_store` rows written, for Channels which had no Store before. */
    collections: number;
    /**
     * The assignments which the v3 tables held and the v4 tables do not, and which were not
     * copied. Each was either removed on a v4 server, or made on a v3 server, after the upgrade,
     * in a Channel which already had its Store.
     */
    notApplied: Array<{ entity: 'Product' | 'Collection'; entityId: string; channelId: string }>;
}

/**
 * @description
 * Drops the v3 `product_channels_channel` and `collection_channels_channel` tables, once no v3
 * server or worker is running. Call it from a migration after the upgrade: in the v4 migration
 * itself if every v3 server was stopped first, or in a later one after a rolling deployment.
 *
 * The assignments of a Channel which a v3 server created after the upgrade are copied when
 * Vendure writes the Channel's Store: on startup, or when the Channel is saved. No v4 server can
 * have changed them before then. Before it drops the tables, this helper brings over what is left
 * of what it can tell was made on v3 servers:
 *
 * - The assignments to Channels which still have no Store, such as one that a v3 server created
 *   since the last v4 startup. It writes their Stores with {@link migrateChannelsToStores}, which
 *   copies their rows.
 * - Any other assignment which the v3 tables hold and the v4 tables do not was either removed on
 *   a v4 server, or made on a v3 server, after the upgrade, in a Channel which already had its
 *   Store. The helper cannot tell which, so it does not copy it. It lists these as "not applied"
 *   in its result and its log. Assign the ones still needed again with `assignProductsToChannel`
 *   or `assignCollectionsToChannel`.
 *
 * It refuses to drop the tables while any row of a Channel without a Store is left, so that no
 * assignment is lost.
 *
 * @example
 * ```ts
 * import { removeLegacyCatalogAssignmentTables } from '\@vendure/core';
 *
 * export class RemoveLegacyTables implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         await removeLegacyCatalogAssignmentTables(queryRunner);
 *     }
 * }
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function removeLegacyCatalogAssignmentTables(
    queryRunner: QueryRunner,
    options: CatalogAssignmentsMigrationOptions = {},
): Promise<LegacyCatalogAssignmentRemovalResult> {
    const log = options.log ?? defaultLog;
    const channelsWithoutStore = Array.from(
        new Set(
            [
                ...(await findRowsWithoutStore(queryRunner, catalogAssignmentTables.product)),
                ...(await findRowsWithoutStore(queryRunner, catalogAssignmentTables.collection)),
            ].map(row => row.channelId),
        ),
    );
    // Writing the Stores copies the rows of their Channels. The copy after it is for rows which
    // another process may have added in between.
    const mirrorCopied = channelsWithoutStore.length
        ? (await migrateChannelsToStores(queryRunner, { log })).catalogAssignmentsCopied
        : { products: 0, collections: 0 };
    const products =
        mirrorCopied.products +
        (await copyLegacyRows(queryRunner, catalogAssignmentTables.product, channelsWithoutStore)).copied;
    const collections =
        mirrorCopied.collections +
        (await copyLegacyRows(queryRunner, catalogAssignmentTables.collection, channelsWithoutStore)).copied;
    const stillWithoutStore = [
        ...(await findRowsWithoutStore(queryRunner, catalogAssignmentTables.product)),
        ...(await findRowsWithoutStore(queryRunner, catalogAssignmentTables.collection)),
    ];
    if (stillWithoutStore.length) {
        const count = stillWithoutStore.reduce((total, row) => total + row.count, 0);
        const channelIds = Array.from(new Set(stillWithoutStore.map(row => row.channelId))).sort();
        throw new Error(
            `${count} Product or Collection assignment(s) of Channel(s) ` +
                `${channelIds.join(', ')} could not be copied, because their Channel has no Store. The v3 ` +
                'tables were not dropped. Delete those rows, or fix the Channels and run ' +
                'migrateChannelsToStores() again.',
        );
    }
    const notApplied: LegacyCatalogAssignmentRemovalResult['notApplied'] = [
        ...(await findMissingRows(queryRunner, catalogAssignmentTables.product)).map(row => ({
            entity: 'Product' as const,
            ...row,
        })),
        ...(await findMissingRows(queryRunner, catalogAssignmentTables.collection)).map(row => ({
            entity: 'Collection' as const,
            ...row,
        })),
    ];
    const dropped: string[] = [];
    for (const entity of catalogEntities) {
        const legacyTable = qualifiedTableName(queryRunner, catalogAssignmentTables[entity].legacyTable);
        if (await queryRunner.hasTable(legacyTable)) {
            await queryRunner.dropTable(legacyTable);
            dropped.push(legacyTable);
        }
    }
    log.info(
        `Copied ${products} Product and ${collections} Collection assignment(s) of Channels which had ` +
            `no Store. Dropped ${dropped.length ? dropped.join(' and ') : 'no tables'}.`,
    );
    if (notApplied.length) {
        log.warn(
            `Not applied: ${notApplied.length} assignment(s) which the v3 tables held and the v4 ` +
                'tables do not. Each was either removed on a v4 server or made on a v3 server after the ' +
                'upgrade. Assign the ones still needed again:\n' +
                notApplied.map(a => `  ${a.entity} ${a.entityId} in Channel ${a.channelId}`).join('\n'),
        );
    }
    return { products, collections, notApplied };
}

/**
 * @description
 * Returns the v3 Product and Collection assignment tables which still exist.
 *
 * @internal
 */
export async function findLegacyCatalogAssignmentTables(queryRunner: QueryRunner): Promise<string[]> {
    const found: string[] = [];
    for (const entity of catalogEntities) {
        const legacyTable = qualifiedTableName(queryRunner, catalogAssignmentTables[entity].legacyTable);
        if (await queryRunner.hasTable(legacyTable)) {
            found.push(legacyTable);
        }
    }
    return found;
}

/**
 * Checks that the Product and Collection assignments of a v3 database have been copied to their
 * Stores. A v3 table with rows next to an empty v4 table means that the helper has not run.
 * Without `synchronize` that is an error which names the helper, since the copy belongs in the
 * reviewed v4 migration. With `synchronize` there is no migration to call it from, so it runs here.
 *
 * Call it after the Store mirror is in sync: the copied rows refer to the Stores.
 *
 * @internal
 */
export async function ensureCatalogAssignmentsMigrated(
    queryRunner: QueryRunner,
    options: { synchronize: boolean } & CatalogAssignmentsMigrationOptions,
): Promise<CatalogAssignmentsMigrationResult | undefined> {
    const pending = await findPendingLegacyTables(queryRunner);
    if (!pending.length) {
        return;
    }
    if (!options.synchronize) {
        throw new Error(
            `The assignments in ${pending.join(' and ')} have not been copied to their Stores. Call ` +
                'migrateCatalogAssignmentsToStores() from a migration, after migrateChannelsToStores(). See ' +
                'https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/database-migration#product-and-collection-assignments',
        );
    }
    // The server and the worker bootstrap at the same time. The process which copies second fails
    // on a duplicate key, or on MySQL and MariaDB is picked as a deadlock victim, possibly before
    // the other has committed. It then checks again, and copies again if rows are still missing.
    const maxAttempts = 3;
    for (let attempt = 1; ; attempt++) {
        await queryRunner.startTransaction();
        try {
            const result = await migrateCatalogAssignmentsToStores(queryRunner, { log: options.log });
            await queryRunner.commitTransaction();
            return result;
        } catch (e: unknown) {
            await queryRunner.rollbackTransaction();
            if (!(await findPendingLegacyTables(queryRunner)).length) {
                return;
            }
            if (!isWriteConflict(e) || attempt >= maxAttempts) {
                throw e;
            }
        }
    }
}

async function findPendingLegacyTables(queryRunner: QueryRunner): Promise<string[]> {
    const pending: string[] = [];
    for (const entity of catalogEntities) {
        const config = catalogAssignmentTables[entity];
        if (await needsCopy(queryRunner, config)) {
            pending.push(qualifiedTableName(queryRunner, config.legacyTable));
        }
    }
    return pending;
}

/**
 * @description
 * Returns the table, and the column holding the Channel or Store id, which hold the assignments of
 * Products or Collections: the v4 table once it has rows, otherwise the v3 table if the database
 * still has it. For helpers which read the assignments of a database being migrated.
 *
 * @internal
 */
export async function findCatalogAssignmentTable(
    queryRunner: QueryRunner,
    entity: CatalogEntity,
): Promise<{ table: string; scopeIdColumn: 'channelId' | 'storeId' }> {
    const config = catalogAssignmentTables[entity];
    const table = qualifiedTableName(queryRunner, config.table);
    const legacyTable = qualifiedTableName(queryRunner, config.legacyTable);
    if (
        (await queryRunner.hasTable(legacyTable)) &&
        (!(await queryRunner.hasTable(table)) || !(await hasRows(queryRunner, table)))
    ) {
        return { table: legacyTable, scopeIdColumn: 'channelId' };
    }
    return { table, scopeIdColumn: 'storeId' };
}
