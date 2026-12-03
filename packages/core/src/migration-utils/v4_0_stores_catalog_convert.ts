import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { ObjectLiteral, QueryResult, QueryRunner, Table, TableColumn } from 'typeorm';

import { getExplicitIdClauses } from './migration-sql';
import { escTable, qualifiedTableName } from './v4_0_role_assignments';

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
    /** The table which says where each row is: a Store assignment table or a v3 Channel table */
    assignments: string;
    scopeIdColumn: 'storeId' | 'channelId';
    entityIdColumn: string;
}

// [key, table, assignment table, its Store or Channel id column, its entity id column]
const ownedCatalogTables: OwnedCatalogTable[] = (
    [
        ['products', 'product', 'product_store', 'storeId', 'productId'],
        ['collections', 'collection', 'collection_store', 'storeId', 'collectionId'],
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
export interface StoreCatalogConversion {
    allStores: string[];
    selectedStores: string[];
    owned: Record<OwnedCatalogKey, number>;
    madeGlobal: Record<'collections' | 'facets' | 'productOptionGroups' | 'assets' | 'facetValues', number>;
    productStoreRows: { hidden: number; removed: number };
    collectionStoreRows: { hidden: number; removed: number };
    listings: { approved: number; paused: number };
}

/**
 * Raw SQL against the tables of the connection, with the `entityPrefix` and, on Postgres, the
 * `schema` of its options.
 */
class CatalogSql {
    constructor(readonly queryRunner: QueryRunner) {}

    esc = (name: string) => this.queryRunner.connection.driver.escape(name);

    tbl = (name: string) => escTable(this.queryRunner, this.qualified(name));

    qualified = (name: string) => qualifiedTableName(this.queryRunner, name);

    hasTable(name: string): Promise<boolean> {
        return this.queryRunner.hasTable(this.qualified(name));
    }

    async tableColumns(name: string): Promise<TableColumn[]> {
        return (await this.queryRunner.getTable(this.qualified(name)))?.columns ?? [];
    }

    async columns(name: string): Promise<string[]> {
        return ((await this.queryRunner.getTable(this.qualified(name)))?.columns ?? []).map(c => c.name);
    }

    /** Runs a statement with named parameters (`:name`, `:...names`) and returns the rows it changed. */
    async run(sql: string, parameters: ObjectLiteral = {}): Promise<number> {
        const result: QueryResult = await this.queryRunner.query(...this.escape(sql, parameters), true);
        return result.affected ?? 0;
    }

    rows<T>(sql: string, parameters: ObjectLiteral = {}): Promise<T[]> {
        return this.queryRunner.query(...this.escape(sql, parameters));
    }

    private escape(sql: string, parameters: ObjectLiteral): [string, any[]] {
        return this.queryRunner.connection.driver.escapeQueryWithParameters(sql, parameters);
    }

    async exists(sql: string, parameters: ObjectLiteral = {}): Promise<boolean> {
        return (await this.rows(sql, parameters)).length > 0;
    }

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
                 AND ims.${e('globalCatalog')} = 'ALL')))`;
    }
}

/**
 * The condition that an assignment row (`rowAlias`, whose Store or Channel id is in
 * `scopeIdColumn`) of a Product, Collection or ProductVariant is for a Store which lists the
 * entity without a row: the Store owns it, or it is global and the Store is `ALL`.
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
 * written: on MySQL and MariaDB a CREATE TABLE commits the open transaction.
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
 * assignments to be in `product_store` and `collection_store`, and every Store to be `SELECTED`.
 *
 * @internal
 */
export async function convertStoreCatalog(queryRunner: QueryRunner): Promise<StoreCatalogConversion> {
    const sql = new CatalogSql(queryRunner);
    const defaultStoreId = await findDefaultStoreId(sql);
    const owned = await deriveOwners(sql, defaultStoreId);
    const madeGlobal = await makeSharedOwnersGlobal(sql);
    const { allStores, selectedStores, allStoreIds } = await setGlobalCatalogs(sql, defaultStoreId);
    // The hidden rows first: the cleanup below removes rows which only repeat what ALL lists
    const productsHidden = await hideUnassigned(sql, allStoreIds, 'product');
    const hidden = await hideUnassigned(sql, allStoreIds, 'collection');
    const productRowsRemoved = await removeImplicitRows(sql, 'product_store');
    const collectionRowsRemoved = await removeImplicitRows(sql, 'collection_store');
    const listings = await writeListings(sql);
    return {
        allStores,
        selectedStores,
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
        { code: DEFAULT_CHANNEL_CODE },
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
 * - a ProductOptionGroup, Asset or FacetValue used by a Product, ProductVariant or Collection
 *   which is in another Store;
 * - a Facet with a value of another owner.
 *
 * Expects the v3 assignments in `product_store` and `collection_store`, and in the v3
 * ProductVariant table, so before any of them are removed.
 */
async function makeSharedOwnersGlobal(sql: CatalogSql): Promise<StoreCatalogConversion['madeGlobal']> {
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
    const inStoresOf =
        (assignments: string, idColumn: string, scopeIdColumn: string) => (join: string, column: string) =>
            `SELECT ${column} AS ${e('targetId')}, r.${e(scopeIdColumn)} AS ${e('storeId')} FROM ${join}
             INNER JOIN ${sql.tbl(assignments)} r ON r.${e(idColumn)} = x.${e(idColumn)}`;
    const inStores = {
        product: inStoresOf('product_store', 'productId', 'storeId'),
        variant: inStoresOf(LEGACY_VARIANT_TABLE, 'productVariantId', 'channelId'),
        collection: inStoresOf('collection_store', 'collectionId', 'storeId'),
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
    const facetValues = await clearOwnersUsedElsewhere(sql, 'facet_value', [
        inStores.product(junction('product_facet_values_facet_value'), `x.${e('facetValueId')}`),
        inStores.variant(junction('product_variant_facet_values_facet_value'), `x.${e('facetValueId')}`),
    ]);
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

async function clearOwners(sql: CatalogSql, table: string, idsQuery: string): Promise<number> {
    const e = sql.esc;
    const ids = (await sql.rows<{ id: string | number }>(idsQuery)).map(row => row.id);
    let cleared = 0;
    for (const chunk of chunks(ids)) {
        cleared += await sql.run(
            `UPDATE ${sql.tbl(table)} SET ${e('ownerStoreId')} = NULL WHERE ${e('id')} IN (:...ids)`,
            { ids: chunk },
        );
    }
    return cleared;
}

/**
 * The default Channel's Store becomes `ALL`, and so does every other Store whose Channel had every
 * global Product which is in some Channel. The others stay `SELECTED`. With no such global
 * Product, only the default Channel's Store becomes `ALL`, so that the others do not start listing
 * global Products which are created later.
 */
async function setGlobalCatalogs(
    sql: CatalogSql,
    defaultStoreId: string,
): Promise<{ allStores: string[]; selectedStores: string[]; allStoreIds: string[] }> {
    const e = sql.esc;
    const assignedGlobalProduct = `p.${e('deletedAt')} IS NULL AND ${sql.isGlobal('p')}
         AND EXISTS (SELECT 1 FROM ${sql.tbl('product_store')} a WHERE a.${e('productId')} = p.${e('id')})`;
    const [{ count }] = await sql.rows<{ count: string | number }>(
        `SELECT COUNT(*) AS ${e('count')} FROM ${sql.tbl('product')} p WHERE ${assignedGlobalProduct}`,
    );
    const stores = await sql.rows<{ id: string | number; code: string; missing: string | number }>(
        `SELECT s.${e('id')} AS ${e('id')}, s.${e('code')} AS ${e('code')},
            (SELECT COUNT(*) FROM ${sql.tbl('product')} p WHERE ${assignedGlobalProduct}
                AND NOT EXISTS (SELECT 1 FROM ${sql.tbl('product_store')} r
                    WHERE r.${e('productId')} = p.${e('id')} AND r.${e('storeId')} = s.${e('id')})
            ) AS ${e('missing')}
         FROM ${sql.tbl('store')} s`,
    );
    const isAll = (store: (typeof stores)[number]) =>
        String(store.id) === defaultStoreId || (Number(store.missing) === 0 && Number(count) > 0);
    const all = stores.filter(isAll);
    for (const chunk of chunks(all.map(s => s.id))) {
        await sql.run(
            `UPDATE ${sql.tbl('store')} SET ${e('globalCatalog')} = 'ALL' WHERE ${e('id')} IN (:...ids)`,
            { ids: chunk },
        );
    }
    const codes = (list: typeof stores) => list.map(s => s.code).sort((a, b) => a.localeCompare(b));
    return {
        allStores: codes(all),
        selectedStores: codes(stores.filter(s => !isAll(s))),
        allStoreIds: all.map(s => String(s.id)),
    };
}

/**
 * In each `ALL` Store, writes a row with `enabled: false` for every global Product or Collection
 * which its Channel did not have, so that the Store does not start showing it: a Product the
 * default Channel lacked, a Product in no Channel, or a Collection.
 */
async function hideUnassigned(
    sql: CatalogSql,
    allStoreIds: string[],
    entity: 'product' | 'collection',
): Promise<number> {
    const e = sql.esc;
    const [table, idColumn, condition] =
        entity === 'product'
            ? ['product_store', 'productId', `c.${e('deletedAt')} IS NULL`]
            : ['collection_store', 'collectionId', `c.${e('isRoot')} = FALSE`];
    let hidden = 0;
    for (const chunk of chunks(allStoreIds)) {
        hidden += await sql.run(
            `INSERT INTO ${sql.tbl(table)} (${e(idColumn)}, ${e('storeId')}, ${e('enabled')})
             SELECT c.${e('id')}, s.${e('id')}, FALSE
             FROM ${sql.tbl(entity)} c
             INNER JOIN ${sql.tbl('store')} s ON s.${e('id')} IN (:...ids)
             WHERE ${condition} AND ${sql.isGlobal('c')}
             AND NOT EXISTS (SELECT 1 FROM ${sql.tbl(table)} r
                 WHERE r.${e(idColumn)} = c.${e('id')} AND r.${e('storeId')} = s.${e('id')})`,
            { ids: chunk },
        );
    }
    return hidden;
}

/**
 * Deletes the rows of Products or Collections which are in their Store without a row, and which
 * hold nothing of their own: they are enabled and have no channel-scoped custom field values.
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
 * and each other column, such as a channel-scoped custom field, is empty or holds its default.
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
        return [
            column.default == null
                ? `${value} IS NULL`
                : `(${value} IS NULL OR ${value} = ${String(column.default)})`,
        ];
    });
    return conditions.length ? `(${conditions.join(' AND ')})` : '1 = 1';
}

/**
 * The condition that an assignment row (`rowAlias` of `rowTable`) needs no row in `table`: the
 * Store lists the entity without a row, and the row holds no value of its own.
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
    return `(${implicitMemberOfRow(queryRunner, table, rowAlias, scopeIdColumn)}
        AND ${await holdsNoValue(queryRunner, rowTable, rowAlias)})`;
}

/**
 * Writes the shop Listings of the v3 ProductVariant assignments: an `APPROVED` Listing for each
 * variant which is not in its Store without a row, and a `PAUSED` one for each variant which is
 * in its Store without a row but was not in the Channel, unless its Product is hidden in the
 * Store. Values of a later v4 table, an `enabled`
 * column and channel-scoped custom fields, are copied, and a row which has any is written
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
    const status = hasEnabled
        ? `CASE WHEN l.${e('enabled')} = FALSE THEN 'PAUSED' ELSE 'APPROVED' END`
        : `'APPROVED'`;
    const insertColumns = [e('productVariantId'), e('storeId'), e('status'), ...customFields.map(e)].join(
        ', ',
    );
    await sql.run(
        `INSERT INTO ${listing} (${idInsert.columns}${insertColumns})
         SELECT ${idInsert.select}l.${e('productVariantId')}, l.${e('channelId')}, ${status}
             ${customFields.map(name => `, l.${e(name)}`).join('')}
         FROM ${legacy} l
         INNER JOIN ${sql.tbl('product_variant')} pv ON pv.${e('id')} = l.${e('productVariantId')}
         WHERE pv.${e('deletedAt')} IS NULL
         AND EXISTS (SELECT 1 FROM ${sql.tbl('store')} s WHERE s.${e('id')} = l.${e('channelId')})
         AND NOT ${await redundantRow(sql.queryRunner, 'listing', LEGACY_VARIANT_TABLE, 'l', 'channelId')}
         AND ${noShopListing(`l.${e('productVariantId')}`, `l.${e('channelId')}`)}`,
    );
    // A variant in its Store without a row, which was not in the Channel in v3. A Product hidden
    // in the Store needs none: the Store does not show its variants anyway.
    await sql.run(
        `INSERT INTO ${listing} (${idInsert.columns}${e('productVariantId')}, ${e('storeId')}, ${e('status')})
         SELECT ${idInsert.select}pv.${e('id')}, s.${e('id')}, 'PAUSED'
         FROM ${sql.tbl('product_variant')} pv
         INNER JOIN ${sql.tbl('product')} p ON p.${e('id')} = pv.${e('productId')}
         INNER JOIN ${sql.tbl('store')} s ON s.${e('id')} = p.${e('ownerStoreId')}
             OR (${sql.isGlobal('p')} AND s.${e('globalCatalog')} = 'ALL')
         WHERE pv.${e('deletedAt')} IS NULL AND p.${e('deletedAt')} IS NULL
         AND NOT EXISTS (SELECT 1 FROM ${legacy} l
             WHERE l.${e('productVariantId')} = pv.${e('id')} AND l.${e('channelId')} = s.${e('id')})
         AND NOT EXISTS (SELECT 1 FROM ${sql.tbl('product_store')} h WHERE h.${e('productId')} = p.${e('id')}
             AND h.${e('storeId')} = s.${e('id')} AND h.${e('enabled')} = FALSE)
         AND ${noShopListing(`pv.${e('id')}`, `s.${e('id')}`)}`,
    );
    const counts = await sql.rows<{ status: string; count: string | number }>(
        `SELECT ${e('status')} AS ${e('status')}, COUNT(*) AS ${e('count')} FROM ${listing}
         WHERE ${e('sellerId')} IS NULL GROUP BY ${e('status')}`,
    );
    const countOf = (value: string) => Number(counts.find(c => c.status === value)?.count ?? 0);
    return { approved: countOf('APPROVED'), paused: countOf('PAUSED') };
}

function chunks<T>(values: T[], size = 500): T[][] {
    const result: T[][] = [];
    for (let i = 0; i < values.length; i += size) {
        result.push(values.slice(i, i + size));
    }
    return result;
}
