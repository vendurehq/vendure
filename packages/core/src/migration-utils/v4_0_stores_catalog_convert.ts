import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { ObjectLiteral, QueryResult, QueryRunner } from 'typeorm';

import { escTable, getExplicitIdClauses, qualifiedTableName } from './v4_0_role_assignments';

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

const ownedCatalogTables: OwnedCatalogTable[] = [
    {
        key: 'products',
        table: 'product',
        assignments: 'product_store',
        scopeIdColumn: 'storeId',
        entityIdColumn: 'productId',
    },
    {
        key: 'collections',
        table: 'collection',
        assignments: 'collection_store',
        scopeIdColumn: 'storeId',
        entityIdColumn: 'collectionId',
    },
    {
        key: 'facets',
        table: 'facet',
        assignments: 'facet_channels_channel',
        scopeIdColumn: 'channelId',
        entityIdColumn: 'facetId',
    },
    {
        key: 'facetValues',
        table: 'facet_value',
        assignments: 'facet_value_channels_channel',
        scopeIdColumn: 'channelId',
        entityIdColumn: 'facetValueId',
    },
    {
        key: 'assets',
        table: 'asset',
        assignments: 'asset_channels_channel',
        scopeIdColumn: 'channelId',
        entityIdColumn: 'assetId',
    },
    {
        key: 'productOptionGroups',
        table: 'product_option_group',
        assignments: 'product_option_group_channels_channel',
        scopeIdColumn: 'channelId',
        entityIdColumn: 'productOptionGroupId',
    },
];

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
    madeGlobal: { collections: number; facets: number; productOptionGroups: number };
    productStoreRows: { removed: number };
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

    async columns(name: string): Promise<string[]> {
        return ((await this.queryRunner.getTable(this.qualified(name)))?.columns ?? []).map(c => c.name);
    }

    /** Runs a statement with named parameters (`:name`, `:...names`) and returns the rows it changed. */
    async run(sql: string, parameters: ObjectLiteral = {}): Promise<number> {
        const [query, values] = this.queryRunner.connection.driver.escapeQueryWithParameters(sql, parameters);
        const result: QueryResult = await this.queryRunner.query(query, values, true);
        return result.affected ?? 0;
    }

    async rows<T>(sql: string, parameters: ObjectLiteral = {}): Promise<T[]> {
        const [query, values] = this.queryRunner.connection.driver.escapeQueryWithParameters(sql, parameters);
        return this.queryRunner.query(query, values);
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
 * The condition that a v3 assignment row (`rowAlias`, whose Channel id is in `scopeIdColumn`) of a
 * Product, Collection or ProductVariant is a member of its Store without a row. For the other
 * catalog tables, undefined.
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
 * Whether the catalog of a v3 database still has to be converted: the v3 ProductVariant table
 * exists, no Store has `globalCatalog: ALL` and no shop Listing has been written. After the
 * conversion, the default Channel's Store, which had every product in v3, is `ALL`.
 *
 * @internal
 */
export async function isStoreCatalogConversionPending(queryRunner: QueryRunner): Promise<boolean> {
    const sql = new CatalogSql(queryRunner);
    const e = sql.esc;
    if (!(await sql.hasTable(LEGACY_VARIANT_TABLE)) || !(await sql.hasTable('listing'))) {
        return false;
    }
    const hasAllStore = await sql.exists(
        `SELECT 1 FROM ${sql.tbl('store')} WHERE ${e('globalCatalog')} = 'ALL' LIMIT 1`,
    );
    const hasListing = await sql.exists(
        `SELECT 1 FROM ${sql.tbl('listing')} WHERE ${e('sellerId')} IS NULL LIMIT 1`,
    );
    return !hasAllStore && !hasListing;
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
    const hidden = await hideUnassignedCollections(sql, allStoreIds);
    const productRowsRemoved = await removeImplicitRows(sql, 'product_store');
    const collectionRowsRemoved = await removeImplicitRows(sql, 'collection_store');
    const listings = await writeListings(sql);
    return {
        allStores,
        selectedStores,
        owned,
        madeGlobal,
        productStoreRows: { removed: productRowsRemoved },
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
    const stores = await sql.rows<{ id: string | number }>(
        `SELECT ${e('id')} AS ${e('id')} FROM ${sql.tbl('store')} WHERE ${e('id')} <> :defaultStoreId`,
        { defaultStoreId },
    );
    const owned = Object.fromEntries(ownedCatalogTables.map(t => [t.key, 0])) as Record<
        OwnedCatalogKey,
        number
    >;
    for (const t of ownedCatalogTables) {
        if (!(await sql.hasTable(t.assignments))) {
            continue;
        }
        const assignments = sql.tbl(t.assignments);
        const id = e(t.entityIdColumn);
        const scope = e(t.scopeIdColumn);
        const notRoot = t.table === 'collection' ? `AND ${e('isRoot')} = FALSE` : '';
        for (const store of stores) {
            owned[t.key] += await sql.run(
                `UPDATE ${sql.tbl(t.table)} SET ${e('ownerStoreId')} = :storeId
                 WHERE ${e('ownerStoreId')} IS NULL AND ${e('ownerSellerId')} IS NULL ${notRoot}
                 AND ${e('id')} IN (SELECT j.${id} FROM ${assignments} j WHERE j.${scope} = :storeId)
                 AND ${e('id')} IN (
                     SELECT j.${id} FROM ${assignments} j WHERE j.${scope} <> :defaultStoreId
                     GROUP BY j.${id} HAVING COUNT(*) = 1
                 )`,
                { storeId: store.id, defaultStoreId },
            );
        }
    }
    return owned;
}

/**
 * A Store-owned row which a row of another owner depends on becomes global again: a Collection
 * with a child of another owner, a Facet with a value of another owner, and a ProductOptionGroup
 * used by a Product of another owner.
 */
async function makeSharedOwnersGlobal(sql: CatalogSql): Promise<StoreCatalogConversion['madeGlobal']> {
    const e = sql.esc;
    const otherOwner = (dependent: string, owner: string) =>
        `${owner}.${e('ownerStoreId')} IS NOT NULL AND (${dependent}.${e('ownerStoreId')} IS NULL
             OR ${dependent}.${e('ownerStoreId')} <> ${owner}.${e('ownerStoreId')})`;
    const facets = await clearOwners(
        sql,
        'facet',
        `SELECT DISTINCT f.${e('id')} AS ${e('id')} FROM ${sql.tbl('facet')} f
         INNER JOIN ${sql.tbl('facet_value')} v ON v.${e('facetId')} = f.${e('id')}
         WHERE ${otherOwner('v', 'f')}`,
    );
    const productOptionGroups = await clearOwners(
        sql,
        'product_option_group',
        `SELECT DISTINCT g.${e('id')} AS ${e('id')} FROM ${sql.tbl('product_option_group')} g
         INNER JOIN ${sql.tbl('product_option_groups_product_option_group')} pg
             ON pg.${e('productOptionGroupId')} = g.${e('id')}
         INNER JOIN ${sql.tbl('product')} p ON p.${e('id')} = pg.${e('productId')}
         WHERE ${otherOwner('p', 'g')}`,
    );
    // A parent made global can make its own parent shared, so repeat up the tree
    let collections = 0;
    for (;;) {
        const cleared = await clearOwners(
            sql,
            'collection',
            `SELECT DISTINCT p.${e('id')} AS ${e('id')} FROM ${sql.tbl('collection')} p
             INNER JOIN ${sql.tbl('collection')} c ON c.${e('parentId')} = p.${e('id')}
             WHERE ${otherOwner('c', 'p')}`,
        );
        if (!cleared) {
            break;
        }
        collections += cleared;
    }
    return { collections, facets, productOptionGroups };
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
 * A Store whose Channel had every global Product becomes `ALL`, and the others stay `SELECTED`.
 * With no global Product at all, only the default Channel's Store becomes `ALL`, so that the
 * others do not start listing global Products which are created later.
 */
async function setGlobalCatalogs(
    sql: CatalogSql,
    defaultStoreId: string,
): Promise<{ allStores: string[]; selectedStores: string[]; allStoreIds: string[] }> {
    const e = sql.esc;
    const globalProduct = `p.${e('deletedAt')} IS NULL AND ${sql.isGlobal('p')}`;
    const [{ count }] = await sql.rows<{ count: string | number }>(
        `SELECT COUNT(*) AS ${e('count')} FROM ${sql.tbl('product')} p WHERE ${globalProduct}`,
    );
    const stores = await sql.rows<{ id: string | number; code: string; missing: string | number }>(
        `SELECT s.${e('id')} AS ${e('id')}, s.${e('code')} AS ${e('code')},
            (SELECT COUNT(*) FROM ${sql.tbl('product')} p WHERE ${globalProduct}
                AND NOT EXISTS (SELECT 1 FROM ${sql.tbl('product_store')} r
                    WHERE r.${e('productId')} = p.${e('id')} AND r.${e('storeId')} = s.${e('id')})
            ) AS ${e('missing')}
         FROM ${sql.tbl('store')} s`,
    );
    const isAll = (store: (typeof stores)[number]) =>
        Number(store.missing) === 0 && (Number(count) > 0 || String(store.id) === defaultStoreId);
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
 * In each `ALL` Store, writes a row with `enabled: false` for every global Collection which its
 * Channel did not have, so that the Store does not start showing it.
 */
async function hideUnassignedCollections(sql: CatalogSql, allStoreIds: string[]): Promise<number> {
    const e = sql.esc;
    let hidden = 0;
    for (const chunk of chunks(allStoreIds)) {
        hidden += await sql.run(
            `INSERT INTO ${sql.tbl('collection_store')} (${e('collectionId')}, ${e('storeId')}, ${e('enabled')})
             SELECT c.${e('id')}, s.${e('id')}, FALSE
             FROM ${sql.tbl('collection')} c
             INNER JOIN ${sql.tbl('store')} s ON s.${e('id')} IN (:...ids)
             WHERE c.${e('isRoot')} = FALSE AND ${sql.isGlobal('c')}
             AND NOT EXISTS (SELECT 1 FROM ${sql.tbl('collection_store')} r
                 WHERE r.${e('collectionId')} = c.${e('id')} AND r.${e('storeId')} = s.${e('id')})`,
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
    const e = sql.esc;
    const target = sql.tbl(table);
    const holdsNothing = (await sql.columns(table))
        .filter(name => !KEY_COLUMNS.has(name))
        .map(name => `AND ${target}.${e(name)} IS NULL`)
        .join(' ');
    return sql.run(
        `DELETE FROM ${target} WHERE ${target}.${e('enabled')} = TRUE ${holdsNothing}
         AND ${implicitMemberOfRow(sql.queryRunner, table, target, 'storeId')}`,
    );
}

/**
 * Writes the shop Listings of the v3 ProductVariant assignments: an `APPROVED` Listing for each
 * variant which is not in its Store without a row, and a `PAUSED` one for each variant which is
 * in its Store without a row but was not in the Channel. Values of a later v4 table, an `enabled`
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
    const holdsValues = [
        ...(hasEnabled ? [`l.${e('enabled')} = FALSE`] : []),
        ...customFields.map(name => `l.${e(name)} IS NOT NULL`),
    ];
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
         AND (NOT ${implicitMemberOfRow(sql.queryRunner, 'listing', 'l', 'channelId')}
             ${holdsValues.length ? `OR ${holdsValues.join(' OR ')}` : ''})
         AND ${noShopListing(`l.${e('productVariantId')}`, `l.${e('channelId')}`)}`,
    );
    // A variant in its Store without a row, which was not in the Channel in v3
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
