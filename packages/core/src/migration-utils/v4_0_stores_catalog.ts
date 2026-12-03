import { QueryRunner } from 'typeorm';

import { Logger } from '../config/logger/vendure-logger';
import { isWriteConflict } from '../service/helpers/store-mirror/store-mirror';

import { qualifiedTableName } from './v4_0_role_assignments';
import {
    convertStoreCatalog,
    isStoreCatalogConversionPending,
    LEGACY_VARIANT_TABLE,
    OwnedCatalogKey,
} from './v4_0_stores_catalog_convert';
import {
    catalogAssignmentTables,
    catalogEntities,
    CatalogEntity,
    copyLegacyRows,
    findMissingRows,
    findMissingVariantRows,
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
 * The result of {@link migrateStoreCatalog}. Stores are named by their code.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface StoreCatalogMigrationResult {
    /**
     * False if there was nothing to migrate: the database has no v3 `product_variant_channels_channel`
     * table, or the helper has already run. All counts are then 0.
     */
    migrated: boolean;
    /** The Stores which now list the whole global catalog (`globalCatalog: ALL`). */
    allStores: string[];
    /** The Stores which list only the global products and collections they have a row for. */
    selectedStores: string[];
    /** The number of rows of each entity which became owned by a Store. */
    owned: Record<OwnedCatalogKey, number>;
    /**
     * The number of rows which would have been owned by a Store, but became global again, because
     * a row of another owner depends on them: a Collection with a child Collection, a Facet with a
     * FacetValue, or a ProductOptionGroup used by a Product, of another owner.
     */
    madeGlobal: { collections: number; facets: number; productOptionGroups: number };
    /** The `product_store` rows deleted because their Product is in the Store without one. */
    productStoreRows: { removed: number };
    /**
     * `hidden`: the `collection_store` rows with `enabled: false` written in `ALL` Stores, for the
     * global Collections which their Channel did not have. `removed`: the rows deleted because their
     * Collection is in the Store without one.
     */
    collectionStoreRows: { hidden: number; removed: number };
    /** The shop Listings written, by status. */
    listings: { approved: number; paused: number };
}

const emptyStoreCatalogResult: StoreCatalogMigrationResult = {
    migrated: false,
    allStores: [],
    selectedStores: [],
    owned: { products: 0, collections: 0, facets: 0, facetValues: 0, assets: 0, productOptionGroups: 0 },
    madeGlobal: { collections: 0, facets: 0, productOptionGroups: 0 },
    productStoreRows: { removed: 0 },
    collectionStoreRows: { hidden: 0, removed: 0 },
    listings: { approved: 0, paused: 0 },
};

/**
 * @description
 * v4.0 data migration for the catalog of each Store: who owns each catalog row, which global
 * products and collections each Store lists, and the Listings of the ProductVariants.
 *
 * In v3, a Channel lists the Products, Collections and ProductVariants assigned to it, and the
 * default Channel has every one. In v4, a Store lists the global products and collections, and the
 * variants of global products, either all of them (`globalCatalog: ALL`) or only those it has a
 * row for (`SELECTED`). It always lists those it owns. A `Listing` row offers a variant in a Store.
 * This helper carries each Channel's catalog across, so that each Store lists what its Channel
 * did:
 *
 * - **Owners.** A Product, Collection, Facet, FacetValue, Asset or ProductOptionGroup which was in
 *   exactly one Channel other than the default Channel becomes owned by that Channel's Store. Every
 *   other row stays global, and so does the root Collection. A Store-owned row becomes global again
 *   if a row of another owner depends on it: see `madeGlobal` in the result. ProductVariants and
 *   ProductOptions follow their Product and ProductOptionGroup.
 * - **ALL or SELECTED.** A Store whose Channel had every global Product becomes `ALL`. A
 *   single-channel install is this case. The others stay `SELECTED`, so that an allow-list stays
 *   an allow-list. If there is no global Product, only the default Channel's Store becomes `ALL`.
 * - **Rows.** A Product or Collection that a Store lists without a row loses its row there, unless
 *   the row holds a value of its own (`enabled: false`, or channel-scoped custom field values). An
 *   `ALL` Store gets a row with `enabled: false` for each global Collection its Channel did not
 *   have. The default Channel's Store keeps its rows for products owned by other Stores, so it
 *   still lists them.
 * - **Listings.** Each v3 row of `product_variant_channels_channel` becomes an `APPROVED` shop
 *   Listing, unless the Store lists the variant without one. A variant which the Store lists
 *   without a row, but which was not in the Channel, gets a `PAUSED` Listing. So a single-channel
 *   install writes no Listings.
 *
 * It first copies any v3 Product and Collection assignments which are not in `product_store` and
 * `collection_store` yet, as {@link migrateCatalogAssignmentsToStores} does. Call it after that
 * helper and {@link migrateChannelsToStores}, which writes the Stores. It runs once: it does
 * nothing if the database has no v3 `product_variant_channels_channel` table, or if a Store
 * already has `globalCatalog: ALL` or a shop Listing exists. It leaves the v3 tables in place;
 * {@link removeLegacyCatalogAssignmentTables} drops them.
 *
 * Seller Channels become Stores here like any other Channel, and their products become owned by
 * their Store.
 *
 * After it has run, {@link findSkuConflicts} lists the SKUs which v4 would reject, now that SKUs
 * are unique per owner.
 *
 * @example
 * ```ts
 * import { migrateCatalogAssignmentsToStores, migrateChannelsToStores, migrateStoreCatalog } from '\@vendure/core';
 *
 * export class V4Migration implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         // ... the generated statements
 *         await migrateChannelsToStores(queryRunner);
 *         await migrateCatalogAssignmentsToStores(queryRunner);
 *         await migrateStoreCatalog(queryRunner);
 *     }
 * }
 * ```
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migrateStoreCatalog(
    queryRunner: QueryRunner,
    options: CatalogAssignmentsMigrationOptions = {},
): Promise<StoreCatalogMigrationResult> {
    const log = options.log ?? defaultLog;
    if (!(await isStoreCatalogConversionPending(queryRunner))) {
        log.info(
            `The Store catalog is already migrated, or the database has no v3 ${LEGACY_VARIANT_TABLE} table.`,
        );
        return emptyStoreCatalogResult;
    }
    // The conversion reads the assignments from the v4 tables
    await copyLegacyRows(queryRunner, catalogAssignmentTables.product);
    await copyLegacyRows(queryRunner, catalogAssignmentTables.collection);
    const result: StoreCatalogMigrationResult = {
        migrated: true,
        ...(await convertStoreCatalog(queryRunner)),
    };
    log.info(formatStoreCatalogMigration(result));
    return result;
}

function formatStoreCatalogMigration(result: StoreCatalogMigrationResult): string {
    const list = (codes: string[]) => (codes.length ? codes.join(', ') : 'none');
    const owned = Object.entries(result.owned)
        .map(([key, count]) => `${count} ${key}`)
        .join(', ');
    const madeGlobal = Object.entries(result.madeGlobal)
        .map(([key, count]) => `${count} ${key}`)
        .join(', ');
    return [
        'Migrated the Store catalog.',
        `  Stores listing the whole global catalog (ALL): ${list(result.allStores)}`,
        `  Stores listing selected global products (SELECTED): ${list(result.selectedStores)}`,
        `  Made owned by their Store: ${owned}`,
        `  Kept global, because a row of another owner depends on them: ${madeGlobal}`,
        `  product_store rows removed: ${result.productStoreRows.removed}`,
        `  collection_store rows removed: ${result.collectionStoreRows.removed}, ` +
            `hidden rows written: ${result.collectionStoreRows.hidden}`,
        `  Listings written: ${result.listings.approved} APPROVED, ${result.listings.paused} PAUSED`,
    ].join('\n');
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
    notApplied: Array<{
        entity: 'Product' | 'Collection' | 'ProductVariant';
        entityId: string;
        channelId: string;
    }>;
}

/**
 * @description
 * Drops the v3 `product_channels_channel`, `collection_channels_channel` and
 * `product_variant_channels_channel` tables, once no v3 server or worker is running. Call it from a migration after the upgrade: in the v4 migration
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
 *   in its result and its log. Assign the ones still needed again with `assignProductsToChannel`,
 *   `assignCollectionsToChannel` or `assignProductVariantsToChannel`. An assignment of an entity
 *   which is in its Store without a row, because the Store owns it or lists the whole global
 *   catalog, is not listed.
 *
 * It refuses to drop the tables while any row of a Channel without a Store is left, so that no
 * assignment is lost, and before {@link migrateStoreCatalog} has run.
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
    if (await isStoreCatalogConversionPending(queryRunner)) {
        throw new Error(
            'The v3 tables were not dropped, because the Store catalog has not been migrated. Call ' +
                'migrateStoreCatalog() first.',
        );
    }
    const channelsWithoutStore = Array.from(
        new Set((await findAllRowsWithoutStore(queryRunner)).map(row => row.channelId)),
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
    const stillWithoutStore = await findAllRowsWithoutStore(queryRunner);
    if (stillWithoutStore.length) {
        const count = stillWithoutStore.reduce((total, row) => total + row.count, 0);
        const channelIds = Array.from(new Set(stillWithoutStore.map(row => row.channelId))).sort();
        throw new Error(
            `${count} Product, Collection or ProductVariant assignment(s) of Channel(s) ` +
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
        ...(await findMissingVariantRows(queryRunner)).map(row => ({
            entity: 'ProductVariant' as const,
            ...row,
        })),
    ];
    const dropped = await findLegacyCatalogAssignmentTables(queryRunner);
    for (const legacyTable of dropped) {
        await queryRunner.dropTable(legacyTable);
    }
    log.info(
        `Copied ${products} Product and ${collections} Collection assignment(s) of Channels which had ` +
            `no Store. Dropped ${dropped.length ? dropped.join(', ') : 'no tables'}.`,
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
 * Returns the v3 Product, Collection and ProductVariant assignment tables which still exist.
 *
 * @internal
 */
export async function findLegacyCatalogAssignmentTables(queryRunner: QueryRunner): Promise<string[]> {
    const found: string[] = [];
    const legacyTables = [
        ...catalogEntities.map(entity => catalogAssignmentTables[entity].legacyTable),
        LEGACY_VARIANT_TABLE,
    ];
    for (const table of legacyTables) {
        const legacyTable = qualifiedTableName(queryRunner, table);
        if (await queryRunner.hasTable(legacyTable)) {
            found.push(legacyTable);
        }
    }
    return found;
}

async function findAllRowsWithoutStore(queryRunner: QueryRunner) {
    return [
        ...(await findRowsWithoutStore(queryRunner, catalogAssignmentTables.product)),
        ...(await findRowsWithoutStore(queryRunner, catalogAssignmentTables.collection)),
        ...(await findRowsWithoutStore(queryRunner, { legacyTable: LEGACY_VARIANT_TABLE })),
    ];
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
    const catalogPending = await isStoreCatalogConversionPending(queryRunner);
    if (!pending.length && !catalogPending) {
        return;
    }
    if (!options.synchronize) {
        throw new Error(
            pending.length
                ? `The assignments in ${pending.join(' and ')} have not been copied to their Stores. Call ` +
                      'migrateCatalogAssignmentsToStores() and migrateStoreCatalog() from a migration, after ' +
                      'migrateChannelsToStores(). See ' +
                      'https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/database-migration#product-and-collection-assignments'
                : `The Store catalog has not been migrated: the v3 ${LEGACY_VARIANT_TABLE} table exists, and ` +
                      'no Store has a Listing or lists the whole global catalog. Call migrateStoreCatalog() from a ' +
                      'migration, after migrateCatalogAssignmentsToStores(). See ' +
                      'https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/database-migration#the-store-catalog',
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
            if (await isStoreCatalogConversionPending(queryRunner)) {
                await migrateStoreCatalog(queryRunner, { log: options.log });
            }
            await queryRunner.commitTransaction();
            return result;
        } catch (e: unknown) {
            await queryRunner.rollbackTransaction();
            if (
                !(await findPendingLegacyTables(queryRunner)).length &&
                !(await isStoreCatalogConversionPending(queryRunner))
            ) {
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
