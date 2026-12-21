import { chunk } from '@vendure/common/lib/shared-utils';
import { QueryRunner, Table, TableColumn } from 'typeorm';

import { IN_LIST_CHUNK_SIZE } from '../connection/in-list-chunk-size';
import { isMysqlDatabase, isPostgresDatabase } from '../connection/timezone-utils';

import { getExplicitIdClauses, MigrationSql, qualifiedTableName } from './migration-sql';
import { V3_DEFAULT_CHANNEL_CODE } from './v3-channels';
import { StoreCatalogMigrationOptions, StoreCatalogMigrationResult } from './v4_0_stores_catalog';

// The steps of migrateStoreCatalog() in v4_0_stores_catalog.ts: the owners of the catalog rows,
// the globalCatalog of each Store, and the exception rows and Listings which follow from them.

/** @internal The v3 table of the ProductVariant assignments, which the `listing` table replaces. */
export const LEGACY_VARIANT_TABLE = 'product_variant_channels_channel';

/** @internal The catalog entities which get an owner, by the key of their count in the result. */
export type OwnedCatalogKey =
    | 'products'
    | 'collections'
    | 'facets'
    | 'facetValues'
    | 'assets'
    | 'productOptionGroups';

interface OwnedCatalogTable {
    key: OwnedCatalogKey;
    table: string;
    /** The v3 table which says in which Channels each row is. The helper never changes it. */
    assignments: string;
    scopeIdColumn: 'channelId';
    entityIdColumn: string;
}

// [key, table, assignment table, its Store or Channel id column, its entity id column]
const ownedCatalogTables: OwnedCatalogTable[] = (
    [
        ['products', 'product', 'product_channels_channel', 'channelId', 'productId'],
        ['collections', 'collection', 'collection_channels_channel', 'channelId', 'collectionId'],
        ['facets', 'facet', 'facet_channels_channel', 'channelId', 'facetId'],
        ['facetValues', 'facet_value', 'facet_value_channels_channel', 'channelId', 'facetValueId'],
        ['assets', 'asset', 'asset_channels_channel', 'channelId', 'assetId'],
        [
            'productOptionGroups',
            'product_option_group',
            'product_option_group_channels_channel',
            'channelId',
            'productOptionGroupId',
        ],
    ] as const
).map(([key, table, assignments, scopeIdColumn, entityIdColumn]) => ({
    key,
    table,
    assignments,
    scopeIdColumn,
    entityIdColumn,
}));

/** The columns of a Store assignment or Listing table which hold no per-Store value. */
const KEY_COLUMNS = new Set([
    'id',
    'createdAt',
    'updatedAt',
    'storeId',
    'channelId',
    'sellerId',
    'sellerScopeKey',
    'status',
    'enabled',
    'productId',
    'collectionId',
    'productVariantId',
]);

/** @internal The counts of {@link convertStoreCatalog}. */
export type StoreCatalogConversion = Omit<StoreCatalogMigrationResult, 'migrated'>;

/** {@link MigrationSql} with the conditions of the Store catalog. */
class CatalogSql extends MigrationSql {
    /** The condition that the owner columns at `alias` are both null. */
    isGlobal(alias: string): string {
        return `${alias}.${this.esc('ownerStoreId')} IS NULL AND ${alias}.${this.esc('ownerSellerId')} IS NULL`;
    }

    /**
     * The condition that the Product at `productAlias` is in the Store `storeRef` without a row:
     * the Store owns it, or it is global and the Store lists the whole global catalog.
     */
    implicitMember(productAlias: string, storeRef: string): string {
        const e = this.esc;
        return `(${productAlias}.${e('ownerStoreId')} = ${storeRef} OR (${this.isGlobal(productAlias)}
             AND EXISTS (SELECT 1 FROM ${this.tbl('store')} ims WHERE ims.${e('id')} = ${storeRef}
                 AND ims.${e('globalCatalog')} = 'ALL_EXCEPT')))`;
    }

    /**
     * The condition that `storeRef` is the default Channel's Store, and the row at `ownerAlias`
     * is owned by another Store whose Channel has the default Channel's Seller. In v3 the default
     * Channel had every Product and Collection, so its assignment of such a row only repeats
     * that; v4 lists the row in its owner's Store. The rows of a Seller's Channel are kept: in a
     * marketplace the default Channel is the shop which offers every Seller's products.
     */
    defaultStoreCopy(ownerAlias: string, storeRef: string): string {
        const e = this.esc;
        // TODO(v4-channels P9-2): seller detection re-owns the rows of Seller Channels to their Seller, and turns these rows into seller Listings
        return `(${ownerAlias}.${e('ownerStoreId')} IS NOT NULL AND ${ownerAlias}.${e('ownerStoreId')} <> ${storeRef}
             AND EXISTS (SELECT 1 FROM ${this.tbl('channel')} dsc
                 INNER JOIN ${this.tbl('channel')} osc ON osc.${e('id')} = ${ownerAlias}.${e('ownerStoreId')}
                 WHERE dsc.${e('id')} = ${storeRef} AND dsc.${e('code')} = '${V3_DEFAULT_CHANNEL_CODE}'
                 AND (osc.${e('sellerId')} = dsc.${e('sellerId')}
                     OR (osc.${e('sellerId')} IS NULL AND dsc.${e('sellerId')} IS NULL))))`;
    }
}

/**
 * The condition that an assignment row (`rowAlias`, whose Store or Channel id is in
 * `scopeIdColumn`) of a Product, Collection or ProductVariant is for a Store which lists the
 * entity without a row: the Store owns it, or it is global and the Store is `ALL_EXCEPT`.
 *
 * @internal
 */
export function implicitMemberOfRow(
    queryRunner: QueryRunner,
    table: 'product_store' | 'collection_store' | 'listing',
    rowAlias: string,
    scopeIdColumn: 'storeId' | 'channelId',
): string {
    const sql = new CatalogSql(queryRunner);
    const e = sql.esc;
    const storeRef = `${rowAlias}.${e(scopeIdColumn)}`;
    if (table === 'listing') {
        return `EXISTS (SELECT 1 FROM ${sql.tbl('product_variant')} imv
             INNER JOIN ${sql.tbl('product')} imp ON imp.${e('id')} = imv.${e('productId')}
             WHERE imv.${e('id')} = ${rowAlias}.${e('productVariantId')} AND ${sql.implicitMember('imp', storeRef)})`;
    }
    const [base, idColumn] =
        table === 'product_store' ? ['product', 'productId'] : ['collection', 'collectionId'];
    return `EXISTS (SELECT 1 FROM ${sql.tbl(base)} ime
         WHERE ime.${e('id')} = ${rowAlias}.${e(idColumn)} AND ${sql.implicitMember('ime', storeRef)})`;
}

/**
 * @internal The table in which `migrateStoreCatalog()` records that it has run. It is dropped with
 * the v3 tables.
 */
export const STORE_CATALOG_MIGRATION_TABLE = 'store_catalog_migration';

/**
 * Whether the catalog of a v3 database still has to be converted: the v3 ProductVariant table
 * exists, and the conversion has not recorded that it ran.
 *
 * @internal
 */
export async function isStoreCatalogConversionPending(queryRunner: QueryRunner): Promise<boolean> {
    const sql = new CatalogSql(queryRunner);
    if (!(await sql.hasTable(LEGACY_VARIANT_TABLE)) || !(await sql.hasTable('listing'))) {
        return false;
    }
    return !(await hasRecordedStoreCatalogMigration(queryRunner));
}

/**
 * Whether `migrateStoreCatalog()` has recorded that it ran.
 *
 * @internal
 */
export async function hasRecordedStoreCatalogMigration(queryRunner: QueryRunner): Promise<boolean> {
    const sql = new CatalogSql(queryRunner);
    return (
        (await sql.hasTable(STORE_CATALOG_MIGRATION_TABLE)) &&
        (await sql.exists(`SELECT 1 FROM ${sql.tbl(STORE_CATALOG_MIGRATION_TABLE)}`))
    );
}

/**
 * Creates the table which records the conversion, if it does not exist. Called before any data is
 * written: on MySQL and MariaDB a CREATE TABLE commits the open transaction, so a new one is
 * started, which the caller's commit or rollback then ends.
 *
 * @internal
 */
export async function prepareStoreCatalogMigrationRecord(queryRunner: QueryRunner): Promise<void> {
    const table = qualifiedTableName(queryRunner, STORE_CATALOG_MIGRATION_TABLE);
    if (!(await queryRunner.hasTable(table))) {
        await queryRunner.createTable(
            new Table({
                name: table,
                // A primary key, which some managed MySQL servers require on every table
                columns: [{ name: 'id', type: 'integer', isPrimary: true }],
            }),
        );
        // A raw START TRANSACTION is for the native drivers only: the Aurora Data API driver
        // starts its transactions through the API
        const type = queryRunner.connection.options.type;
        if ((type === 'mysql' || type === 'mariadb') && queryRunner.isTransactionActive) {
            await queryRunner.query('START TRANSACTION');
        }
    }
}

/**
 * Undoes what an earlier run which stopped part-way wrote, so that the conversion starts from the
 * v3 assignments again: every Store `ONLY`, no Store owners, no shop Listings, and no
 * `product_store` or `collection_store` row without a v3 row. The caller then copies the v3 rows
 * again. Before the first run this changes nothing.
 *
 * @internal
 */
export async function resetStoreCatalogConversion(queryRunner: QueryRunner): Promise<void> {
    const sql = new CatalogSql(queryRunner);
    const e = sql.esc;
    await sql.run(`UPDATE ${sql.tbl('store')} SET ${e('globalCatalog')} = 'ONLY'`);
    for (const t of ownedCatalogTables) {
        await sql.run(
            `UPDATE ${sql.tbl(t.table)} SET ${e('ownerStoreId')} = NULL WHERE ${e('ownerStoreId')} IS NOT NULL`,
        );
    }
    await sql.run(`DELETE FROM ${sql.tbl('listing')} WHERE ${e('sellerId')} IS NULL`);
    for (const [table, legacy, idColumn] of [
        ['product_store', 'product_channels_channel', 'productId'],
        ['collection_store', 'collection_channels_channel', 'collectionId'],
    ]) {
        if (await sql.hasTable(legacy)) {
            await sql.run(
                `DELETE FROM ${sql.tbl(table)} WHERE NOT EXISTS (SELECT 1 FROM ${sql.tbl(legacy)} l
                     WHERE l.${e(idColumn)} = ${sql.tbl(table)}.${e(idColumn)}
                     AND l.${e('channelId')} = ${sql.tbl(table)}.${e('storeId')})`,
            );
        }
    }
}

/**
 * Records that the conversion has run. Written last, so that a run which stopped earlier is not
 * recorded.
 *
 * @internal
 */
export async function recordStoreCatalogMigration(queryRunner: QueryRunner): Promise<void> {
    const sql = new CatalogSql(queryRunner);
    await sql.run(`INSERT INTO ${sql.tbl(STORE_CATALOG_MIGRATION_TABLE)} (${sql.esc('id')}) VALUES (1)`);
}

/**
 * Converts the copied v3 assignments into the v4 catalog. Expects the Product and Collection
 * assignments to be in `product_store` and `collection_store`, as {@link resetStoreCatalogConversion}
 * leaves them. The owners and `globalCatalog` are derived from the v3 tables, which no step
 * changes.
 *
 * @internal
 */
export async function convertStoreCatalog(
    queryRunner: QueryRunner,
    options: Required<Pick<StoreCatalogMigrationOptions, 'allExceptStores'>>,
): Promise<StoreCatalogConversion> {
    const sql = new CatalogSql(queryRunner);
    const defaultStoreId = await findDefaultStoreId(sql);
    const owned = await deriveOwners(sql, defaultStoreId);
    const madeGlobal = await makeSharedOwnersGlobal(sql, defaultStoreId);
    const { allExceptStores, onlyStores, allExceptStoreIds } = await setGlobalCatalogs(
        sql,
        defaultStoreId,
        options.allExceptStores,
    );
    // The hidden rows first: the cleanup below removes rows which only repeat what ALL lists
    const productsHidden = await hideUnassigned(sql, allExceptStoreIds, 'product');
    const hidden = await hideUnassigned(sql, allExceptStoreIds, 'collection');
    const productRowsRemoved = await removeImplicitRows(sql, 'product_store');
    const collectionRowsRemoved = await removeImplicitRows(sql, 'collection_store');
    const listings = await writeListings(sql);
    return {
        allExceptStores,
        onlyStores,
        owned,
        madeGlobal,
        productStoreRows: { hidden: productsHidden, removed: productRowsRemoved },
        collectionStoreRows: { hidden, removed: collectionRowsRemoved },
        listings,
    };
}

async function findDefaultStoreId(sql: CatalogSql): Promise<string> {
    const e = sql.esc;
    const rows = await sql.rows<{ id: string | number }>(
        `SELECT s.${e('id')} AS ${e('id')} FROM ${sql.tbl('store')} s
         INNER JOIN ${sql.tbl('channel')} c ON c.${e('id')} = s.${e('id')}
         WHERE c.${e('code')} = :code`,
        { code: V3_DEFAULT_CHANNEL_CODE },
    );
    if (!rows.length) {
        throw new Error(
            'The default Channel has no Store. Call migrateChannelsToStores() before migrateStoreCatalog().',
        );
    }
    return String(rows[0].id);
}

/**
 * A row in exactly one Store other than the default Channel's becomes owned by that Store. Every
 * other row stays global. The root Collection always stays global.
 */
async function deriveOwners(
    sql: CatalogSql,
    defaultStoreId: string,
): Promise<Record<OwnedCatalogKey, number>> {
    const e = sql.esc;
    const owned = Object.fromEntries(ownedCatalogTables.map(t => [t.key, 0])) as Record<
        OwnedCatalogKey,
        number
    >;
    for (const t of ownedCatalogTables) {
        if (!(await sql.hasTable(t.assignments))) {
            continue;
        }
        const target = sql.tbl(t.table);
        const id = e(t.entityIdColumn);
        const scope = e(t.scopeIdColumn);
        // The assignments to Stores other than the default Channel's
        const otherStores = `${sql.tbl(t.assignments)} j
             INNER JOIN ${sql.tbl('store')} s ON s.${e('id')} = j.${scope}
             WHERE j.${scope} <> :defaultStoreId`;
        const notRoot = t.table === 'collection' ? `AND ${target}.${e('isRoot')} = FALSE` : '';
        owned[t.key] = await sql.run(
            `UPDATE ${target} SET ${e('ownerStoreId')} = (
                 SELECT j.${scope} FROM ${otherStores} AND j.${id} = ${target}.${e('id')} LIMIT 1
             )
             WHERE ${target}.${e('ownerStoreId')} IS NULL AND ${target}.${e('ownerSellerId')} IS NULL ${notRoot}
             AND ${target}.${e('id')} IN (SELECT j.${id} FROM ${otherStores} GROUP BY j.${id} HAVING COUNT(*) = 1)`,
            { defaultStoreId },
        );
    }
    return owned;
}

/**
 * A Store-owned row which is used outside its Store becomes global again, so that every Store
 * which lists a row also sees what the row shows:
 *
 * - a Collection with a child of another owner;
 * - a ProductOptionGroup used by a Product, an Asset used by a Product, ProductVariant or
 *   Collection, or a FacetValue used by a Product or ProductVariant or in a Collection's filters,
 *   which is in another Store;
 * - a Facet with a value of another owner.
 *
 * Where a row is comes from the v3 tables. The default Channel's assignment of a row which another
 * Store owns does not count: in v3 the default Channel had every row.
 */
async function makeSharedOwnersGlobal(
    sql: CatalogSql,
    defaultStoreId: string,
): Promise<StoreCatalogConversion['madeGlobal']> {
    const e = sql.esc;
    // A parent made global can make its own parent shared, so repeat up the tree
    let collections = 0;
    for (;;) {
        const cleared = await clearOwners(
            sql,
            'collection',
            `SELECT DISTINCT p.${e('id')} AS ${e('id')} FROM ${sql.tbl('collection')} p
             INNER JOIN ${sql.tbl('collection')} c ON c.${e('parentId')} = p.${e('id')}
             WHERE p.${e('ownerStoreId')} IS NOT NULL AND (c.${e('ownerStoreId')} IS NULL
                 OR c.${e('ownerStoreId')} <> p.${e('ownerStoreId')})`,
        );
        if (!cleared) {
            break;
        }
        collections += cleared;
    }
    // The Stores of each Product, ProductVariant and Collection, by the uses of a related row:
    // (the related row's id, a Store which lists the row using it)
    // ownerOf joins the row which has the owner (alias d) of the assigned row (alias r)
    const inStoresOf =
        (assignments: string, idColumn: string, ownerOf: string) => (join: string, column: string) =>
            `SELECT ${column} AS ${e('targetId')}, r.${e('channelId')} AS ${e('storeId')} FROM ${join}
             INNER JOIN ${sql.tbl(assignments)} r ON r.${e(idColumn)} = x.${e(idColumn)}
             ${ownerOf}
             WHERE NOT ${sql.defaultStoreCopy('d', `r.${e('channelId')}`)}`;
    const inStores = {
        product: inStoresOf(
            'product_channels_channel',
            'productId',
            `INNER JOIN ${sql.tbl('product')} d ON d.${e('id')} = r.${e('productId')}`,
        ),
        variant: inStoresOf(
            LEGACY_VARIANT_TABLE,
            'productVariantId',
            `INNER JOIN ${sql.tbl('product_variant')} dv ON dv.${e('id')} = r.${e('productVariantId')}
             INNER JOIN ${sql.tbl('product')} d ON d.${e('id')} = dv.${e('productId')}`,
        ),
        collection: inStoresOf(
            'collection_channels_channel',
            'collectionId',
            `INNER JOIN ${sql.tbl('collection')} d ON d.${e('id')} = r.${e('collectionId')}`,
        ),
    };
    // An entity's own row, aliased as x with its id as the join column
    const self = (table: string, idColumn: string, column: string) =>
        `(SELECT ${e('id')} AS ${e(idColumn)}, ${e(column)} AS ${e(column)} FROM ${sql.tbl(table)}) x`;
    const junction = (table: string) => `${sql.tbl(table)} x`;
    const productOptionGroups = await clearOwnersUsedElsewhere(sql, 'product_option_group', [
        inStores.product(
            junction('product_option_groups_product_option_group'),
            `x.${e('productOptionGroupId')}`,
        ),
    ]);
    const assets = await clearOwnersUsedElsewhere(sql, 'asset', [
        inStores.product(self('product', 'productId', 'featuredAssetId'), `x.${e('featuredAssetId')}`),
        inStores.product(junction('product_asset'), `x.${e('assetId')}`),
        inStores.variant(
            self('product_variant', 'productVariantId', 'featuredAssetId'),
            `x.${e('featuredAssetId')}`,
        ),
        inStores.variant(junction('product_variant_asset'), `x.${e('assetId')}`),
        inStores.collection(
            self('collection', 'collectionId', 'featuredAssetId'),
            `x.${e('featuredAssetId')}`,
        ),
        inStores.collection(junction('collection_asset'), `x.${e('assetId')}`),
    ]);
    const facetValues =
        (await clearOwnersUsedElsewhere(sql, 'facet_value', [
            inStores.product(junction('product_facet_values_facet_value'), `x.${e('facetValueId')}`),
            inStores.variant(junction('product_variant_facet_values_facet_value'), `x.${e('facetValueId')}`),
        ])) + (await clearFacetValuesInCollectionFilters(sql, defaultStoreId));
    const facets = await clearOwners(
        sql,
        'facet',
        `SELECT DISTINCT f.${e('id')} AS ${e('id')} FROM ${sql.tbl('facet')} f
         INNER JOIN ${sql.tbl('facet_value')} v ON v.${e('facetId')} = f.${e('id')}
         WHERE f.${e('ownerStoreId')} IS NOT NULL AND (v.${e('ownerStoreId')} IS NULL
             OR v.${e('ownerStoreId')} <> f.${e('ownerStoreId')})`,
    );
    return { collections, facets, productOptionGroups, assets, facetValues };
}

/**
 * Makes global the Store-owned rows of the table which one of the uses puts in another Store. Each
 * use selects `targetId` (the row of the table) and `storeId` (a Store where it is used).
 */
async function clearOwnersUsedElsewhere(sql: CatalogSql, table: string, uses: string[]): Promise<number> {
    const e = sql.esc;
    let cleared = 0;
    for (const use of uses) {
        cleared += await clearOwners(
            sql,
            table,
            `SELECT DISTINCT o.${e('id')} AS ${e('id')} FROM ${sql.tbl(table)} o
             INNER JOIN (${use}) u ON u.${e('targetId')} = o.${e('id')}
             WHERE o.${e('ownerStoreId')} IS NOT NULL AND u.${e('storeId')} <> o.${e('ownerStoreId')}`,
        );
    }
    return cleared;
}

/**
 * Makes global the Store-owned FacetValues which the filters of a Collection in another Store
 * select by id. The filters are JSON, so they are read here rather than in SQL.
 */
async function clearFacetValuesInCollectionFilters(sql: CatalogSql, defaultStoreId: string): Promise<number> {
    const e = sql.esc;
    const collections = await sql.rows<{ id: string | number; filters: unknown; ownerStoreId: unknown }>(
        `SELECT ${e('id')} AS ${e('id')}, ${e('filters')} AS ${e('filters')},
             ${e('ownerStoreId')} AS ${e('ownerStoreId')}
         FROM ${sql.tbl('collection')} WHERE ${e('filters')} LIKE '%facetValueIds%'`,
    );
    if (!collections.length) {
        return 0;
    }
    const usedIn = new Map<string, string[]>();
    for (const collection of collections) {
        usedIn.set(String(collection.id), facetValueIdsOfFilters(collection.filters));
    }
    const stores = await sql.rows<{ collectionId: string | number; storeId: string | number }>(
        `SELECT ${e('collectionId')} AS ${e('collectionId')}, ${e('channelId')} AS ${e('storeId')}
         FROM ${sql.tbl('collection_channels_channel')}`,
    );
    const owners = new Map(
        (
            await sql.rows<{ id: string | number; ownerStoreId: string | number | null }>(
                `SELECT ${e('id')} AS ${e('id')}, ${e('ownerStoreId')} AS ${e('ownerStoreId')}
                 FROM ${sql.tbl('facet_value')} WHERE ${e('ownerStoreId')} IS NOT NULL`,
            )
        ).map(row => [String(row.id), String(row.ownerStoreId)]),
    );
    const collectionOwners = new Map(
        collections.map(c => [
            String(c.id),
            c.ownerStoreId == null ? null : String(c.ownerStoreId as string),
        ]),
    );
    // The Stores whose Channel has the default Channel's Seller (see defaultStoreCopy())
    const sameSeller = new Set(
        (
            await sql.rows<{ id: string | number }>(
                `SELECT c.${e('id')} AS ${e('id')} FROM ${sql.tbl('channel')} c
                 INNER JOIN ${sql.tbl('channel')} d ON d.${e('code')} = :code
                 WHERE c.${e('sellerId')} = d.${e('sellerId')}
                     OR (c.${e('sellerId')} IS NULL AND d.${e('sellerId')} IS NULL)`,
                { code: V3_DEFAULT_CHANNEL_CODE },
            )
        ).map(row => String(row.id)),
    );
    const shared = new Set<string>();
    for (const row of stores) {
        const collectionId = String(row.collectionId);
        const storeId = String(row.storeId);
        const collectionOwner = collectionOwners.get(collectionId);
        // The default Channel's copy of another Store's Collection
        if (
            storeId === defaultStoreId &&
            collectionOwner != null &&
            collectionOwner !== storeId &&
            sameSeller.has(collectionOwner)
        ) {
            continue;
        }
        for (const facetValueId of usedIn.get(collectionId) ?? []) {
            const owner = owners.get(facetValueId);
            if (owner != null && owner !== storeId) {
                shared.add(facetValueId);
            }
        }
    }
    let cleared = 0;
    for (const idChunk of chunk([...shared], IN_LIST_CHUNK_SIZE)) {
        cleared += await sql.run(
            `UPDATE ${sql.tbl('facet_value')} SET ${e('ownerStoreId')} = NULL WHERE ${e('id')} IN (:...ids)`,
            { ids: idChunk },
        );
    }
    return cleared;
}

/** The FacetValue ids in the `facetValueIds` arguments of a Collection's filters. */
function facetValueIdsOfFilters(filters: unknown): string[] {
    const parse = (value: unknown): unknown => {
        try {
            return typeof value === 'string' ? JSON.parse(value) : value;
        } catch {
            return undefined;
        }
    };
    const list = parse(filters);
    if (!Array.isArray(list)) {
        return [];
    }
    return list.flatMap((filter: { args?: Array<{ name?: string; value?: unknown }> }) =>
        (filter?.args ?? [])
            .filter(arg => arg?.name === 'facetValueIds')
            .flatMap(arg => {
                const ids = parse(arg.value);
                return Array.isArray(ids) ? ids.map(id => String(id)) : [];
            }),
    );
}

async function clearOwners(sql: CatalogSql, table: string, idsQuery: string): Promise<number> {
    const e = sql.esc;
    const ids = (await sql.rows<{ id: string | number }>(idsQuery)).map(row => row.id);
    let cleared = 0;
    for (const idChunk of chunk(ids, IN_LIST_CHUNK_SIZE)) {
        cleared += await sql.run(
            `UPDATE ${sql.tbl(table)} SET ${e('ownerStoreId')} = NULL WHERE ${e('id')} IN (:...ids)`,
            { ids: idChunk },
        );
    }
    return cleared;
}

/**
 * The default Channel's Store becomes `ALL_EXCEPT`. With `'detect'`, so does every other Store whose
 * Channel had every global Product which is in some Channel. The others become `ONLY`. With no
 * such global Product, only the default Channel's Store becomes `ALL_EXCEPT`, so that the others do not
 * start listing global Products which are created later.
 */
async function setGlobalCatalogs(
    sql: CatalogSql,
    defaultStoreId: string,
    allExceptStores: 'detect' | 'defaultOnly',
): Promise<{ allExceptStores: string[]; onlyStores: string[]; allExceptStoreIds: string[] }> {
    const e = sql.esc;
    const v3Products = sql.tbl('product_channels_channel');
    const assignedGlobalProduct = `p.${e('deletedAt')} IS NULL AND ${sql.isGlobal('p')}
         AND EXISTS (SELECT 1 FROM ${v3Products} a WHERE a.${e('productId')} = p.${e('id')})`;
    const [{ count }] = await sql.rows<{ count: string | number }>(
        `SELECT COUNT(*) AS ${e('count')} FROM ${sql.tbl('product')} p WHERE ${assignedGlobalProduct}`,
    );
    const stores = await sql.rows<{ id: string | number; code: string; missing: string | number }>(
        `SELECT s.${e('id')} AS ${e('id')}, s.${e('code')} AS ${e('code')},
            (SELECT COUNT(*) FROM ${sql.tbl('product')} p WHERE ${assignedGlobalProduct}
                AND NOT EXISTS (SELECT 1 FROM ${v3Products} r
                    WHERE r.${e('productId')} = p.${e('id')} AND r.${e('channelId')} = s.${e('id')})
            ) AS ${e('missing')}
         FROM ${sql.tbl('store')} s`,
    );
    const isAll = (store: (typeof stores)[number]) =>
        String(store.id) === defaultStoreId ||
        (allExceptStores === 'detect' && Number(store.missing) === 0 && Number(count) > 0);
    const all = stores.filter(isAll);
    for (const [value, list] of [
        ['ALL_EXCEPT', all],
        ['ONLY', stores.filter(s => !isAll(s))],
    ] as const) {
        for (const idChunk of chunk(
            list.map(s => s.id),
            IN_LIST_CHUNK_SIZE,
        )) {
            await sql.run(
                `UPDATE ${sql.tbl('store')} SET ${e('globalCatalog')} = :value WHERE ${e('id')} IN (:...ids)`,
                { value, ids: idChunk },
            );
        }
    }
    const codes = (list: typeof stores) => list.map(s => s.code).sort((a, b) => a.localeCompare(b));
    return {
        allExceptStores: codes(all),
        onlyStores: codes(stores.filter(s => !isAll(s))),
        allExceptStoreIds: all.map(s => String(s.id)),
    };
}

/**
 * In each `ALL_EXCEPT` Store, writes a row with `enabled: false` for every global Product or Collection
 * which its Channel did not have, so that the Store does not start showing it: a Product the
 * default Channel lacked, a Product in no Channel, or a Collection.
 */
async function hideUnassigned(
    sql: CatalogSql,
    allExceptStoreIds: string[],
    entity: 'product' | 'collection',
): Promise<number> {
    const e = sql.esc;
    const [table, idColumn, condition] =
        entity === 'product'
            ? ['product_store', 'productId', `c.${e('deletedAt')} IS NULL`]
            : ['collection_store', 'collectionId', `c.${e('isRoot')} = FALSE`];
    let hidden = 0;
    for (const idChunk of chunk(allExceptStoreIds, IN_LIST_CHUNK_SIZE)) {
        hidden += await sql.run(
            `INSERT INTO ${sql.tbl(table)} (${e(idColumn)}, ${e('storeId')}, ${e('enabled')})
             SELECT c.${e('id')}, s.${e('id')}, FALSE
             FROM ${sql.tbl(entity)} c
             INNER JOIN ${sql.tbl('store')} s ON s.${e('id')} IN (:...ids)
             WHERE ${condition} AND ${sql.isGlobal('c')}
             AND NOT EXISTS (SELECT 1 FROM ${sql.tbl(table)} r
                 WHERE r.${e(idColumn)} = c.${e('id')} AND r.${e('storeId')} = s.${e('id')})`,
            { ids: idChunk },
        );
    }
    return hidden;
}

/**
 * Deletes the rows of Products or Collections which are in their Store without a row, and which
 * hold nothing of their own: they are enabled and have no Store-scoped custom field values.
 * Also deletes the default Channel's rows of those which another Store owns.
 */
async function removeImplicitRows(
    sql: CatalogSql,
    table: 'product_store' | 'collection_store',
): Promise<number> {
    const target = sql.tbl(table);
    return sql.run(
        `DELETE FROM ${target} WHERE ${await redundantRow(sql.queryRunner, table, table, target, 'storeId')}`,
    );
}

/**
 * The condition that a row (`rowAlias`) of `rowTable` holds no value of its own: it is enabled,
 * and each other column, such as a Store-scoped custom field, is empty or holds its default.
 *
 * @internal
 */
export async function holdsNoValue(
    queryRunner: QueryRunner,
    rowTable: string,
    rowAlias: string,
): Promise<string> {
    const sql = new CatalogSql(queryRunner);
    const conditions = (await sql.tableColumns(rowTable)).flatMap(column => {
        const value = `${rowAlias}.${sql.esc(column.name)}`;
        if (column.name === 'enabled') {
            return [`${value} = TRUE`];
        }
        if (KEY_COLUMNS.has(column.name)) {
            return [];
        }
        // A custom field with a default value holds it unless it was set
        const isDefault = equalsDefault(queryRunner, value, column);
        return [isDefault ? `(${value} IS NULL OR ${isDefault})` : `${value} IS NULL`];
    });
    return conditions.length ? `(${conditions.join(' AND ')})` : '1 = 1';
}

/**
 * The condition that the column at `value` holds its default, or `undefined` when the column has
 * no default which can be compared: none, or an expression such as a function call. A value then
 * counts as one of the row's own, so the row is kept.
 *
 * `TableColumn.default` is the SQL of the default: a number, a boolean or a quoted string. On
 * MySQL, TypeORM quotes the default without escaping it, so a default with a quote in it, and an
 * expression default, are not compared. A json column is compared as text, as Postgres has no `=`
 * for json, and MySQL would compare a string with it as a JSON string.
 */
function equalsDefault(queryRunner: QueryRunner, value: string, column: TableColumn): string | undefined {
    const literal = column.default == null ? undefined : String(column.default).trim();
    const type = queryRunner.connection.options.type;
    // TypeORM quotes a MySQL default without escaping it, and MySQL reads a backslash as an
    // escape, so a quote or a backslash inside the string cannot be compared there
    const stringLiteral = isMysqlDatabase(type) ? /^'[^'\\]*'$/ : /^'(?:[^']|'')*'$/;
    if (
        literal === undefined ||
        !(/^-?\d+(\.\d+)?$/.test(literal) || /^(true|false)$/i.test(literal) || stringLiteral.test(literal))
    ) {
        return undefined;
    }
    if (column.type === 'json') {
        const text = isPostgresDatabase(type) ? 'TEXT' : isMysqlDatabase(type) ? 'CHAR' : undefined;
        if (text) {
            return `CAST(${value} AS ${text}) = CAST(${literal} AS ${text})`;
        }
    }
    return `${value} = ${literal}`;
}

/**
 * The condition that an assignment row (`rowAlias` of `rowTable`) needs no row in `table`: the
 * Store lists the entity without a row, and the row holds no value of its own; or it is the
 * default Channel's row of an entity which another Store owns.
 *
 * @internal
 */
export async function redundantRow(
    queryRunner: QueryRunner,
    table: 'product_store' | 'collection_store' | 'listing',
    rowTable: string,
    rowAlias: string,
    scopeIdColumn: 'storeId' | 'channelId',
): Promise<string> {
    const sql = new CatalogSql(queryRunner);
    const e = sql.esc;
    const storeRef = `${rowAlias}.${e(scopeIdColumn)}`;
    const owner =
        table === 'listing'
            ? `SELECT 1 FROM ${sql.tbl('product_variant')} dv
               INNER JOIN ${sql.tbl('product')} d ON d.${e('id')} = dv.${e('productId')}
               WHERE dv.${e('id')} = ${rowAlias}.${e('productVariantId')}`
            : table === 'product_store'
              ? `SELECT 1 FROM ${sql.tbl('product')} d WHERE d.${e('id')} = ${rowAlias}.${e('productId')}`
              : `SELECT 1 FROM ${sql.tbl('collection')} d WHERE d.${e('id')} = ${rowAlias}.${e('collectionId')}`;
    return `((${implicitMemberOfRow(queryRunner, table, rowAlias, scopeIdColumn)}
        AND ${await holdsNoValue(queryRunner, rowTable, rowAlias)})
        OR EXISTS (${owner} AND ${sql.defaultStoreCopy('d', storeRef)}))`;
}

/**
 * Writes the shop Listings of the v3 ProductVariant assignments: a `LISTED` Listing for each
 * variant which is not in its Store without a row, and a `PAUSED` one for each variant which is
 * in its Store without a row but was not in the Channel, unless its Product is hidden in the
 * Store. Values of a later v4 table, an `enabled`
 * column and Store-scoped custom fields, are copied, and a row which has any is written
 * whatever the Store.
 */
async function writeListings(sql: CatalogSql): Promise<StoreCatalogConversion['listings']> {
    const e = sql.esc;
    const listing = sql.tbl('listing');
    const legacy = sql.tbl(LEGACY_VARIANT_TABLE);
    const legacyColumns = await sql.columns(LEGACY_VARIANT_TABLE);
    const listingColumns = new Set(await sql.columns('listing'));
    const customFields = legacyColumns.filter(name => !KEY_COLUMNS.has(name) && listingColumns.has(name));
    const hasEnabled = legacyColumns.includes('enabled');
    const idInsert = await getExplicitIdClauses(sql.queryRunner, sql.qualified('listing'));
    const noShopListing = (variantRef: string, storeRef: string) =>
        `NOT EXISTS (SELECT 1 FROM ${listing} x WHERE x.${e('productVariantId')} = ${variantRef}
             AND x.${e('storeId')} = ${storeRef} AND x.${e('sellerId')} IS NULL)`;
    const insertColumns = [e('productVariantId'), e('storeId'), e('status'), ...customFields.map(e)].join(
        ', ',
    );
    const redundant = await redundantRow(sql.queryRunner, 'listing', LEGACY_VARIANT_TABLE, 'l', 'channelId');
    // A LISTED Listing per v3 row, or PAUSED for a later v4 enabled: false
    const written = { listed: 0, paused: 0 };
    for (const [status, condition] of hasEnabled
        ? ([
              ['LISTED', `l.${e('enabled')} = TRUE`],
              ['PAUSED', `l.${e('enabled')} = FALSE`],
          ] as const)
        : ([['LISTED', '1 = 1']] as const)) {
        written[status === 'LISTED' ? 'listed' : 'paused'] += await sql.run(
            `INSERT INTO ${listing} (${idInsert.columns}${insertColumns})
             SELECT ${idInsert.select}l.${e('productVariantId')}, l.${e('channelId')}, '${status}'
                 ${customFields.map(name => `, l.${e(name)}`).join('')}
             FROM ${legacy} l
             INNER JOIN ${sql.tbl('product_variant')} pv ON pv.${e('id')} = l.${e('productVariantId')}
             WHERE pv.${e('deletedAt')} IS NULL AND ${condition}
             AND EXISTS (SELECT 1 FROM ${sql.tbl('store')} s WHERE s.${e('id')} = l.${e('channelId')})
             AND NOT ${redundant}
             AND ${noShopListing(`l.${e('productVariantId')}`, `l.${e('channelId')}`)}`,
        );
    }
    // A variant in its Store without a row, which was not in the Channel in v3. A Product hidden
    // in the Store needs none: the Store does not show its variants anyway.
    written.paused += await sql.run(
        `INSERT INTO ${listing} (${idInsert.columns}${e('productVariantId')}, ${e('storeId')}, ${e('status')})
         SELECT ${idInsert.select}pv.${e('id')}, s.${e('id')}, 'PAUSED'
         FROM ${sql.tbl('product_variant')} pv
         INNER JOIN ${sql.tbl('product')} p ON p.${e('id')} = pv.${e('productId')}
         INNER JOIN ${sql.tbl('store')} s ON s.${e('id')} = p.${e('ownerStoreId')}
             OR (${sql.isGlobal('p')} AND s.${e('globalCatalog')} = 'ALL_EXCEPT')
         WHERE pv.${e('deletedAt')} IS NULL AND p.${e('deletedAt')} IS NULL
         AND NOT EXISTS (SELECT 1 FROM ${legacy} l
             WHERE l.${e('productVariantId')} = pv.${e('id')} AND l.${e('channelId')} = s.${e('id')})
         AND NOT EXISTS (SELECT 1 FROM ${sql.tbl('product_store')} h WHERE h.${e('productId')} = p.${e('id')}
             AND h.${e('storeId')} = s.${e('id')} AND h.${e('enabled')} = FALSE)
         AND ${noShopListing(`pv.${e('id')}`, `s.${e('id')}`)}`,
    );
    return written;
}
