/* eslint-disable no-console */
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { QueryRunner } from 'typeorm';

import { getDataSource } from '../connection/get-data-source';

import { escTable, qualifiedTableName } from './v4_0_role_assignments';
import { findCatalogAssignmentTable } from './v4_0_stores_catalog';
import { CatalogEntity } from './v4_0_stores_catalog_rows';

/**
 * @description
 * One slug that more than one Product or Collection uses in the same language, where v4 requires
 * it to be unique: in one Channel, or among global entities.
 *
 * @since 4.0.0
 * @docsCategory migration
 */
export interface SlugConflict {
    entity: 'Product' | 'Collection';
    /**
     * True if the entities are global ones, which must be unique among themselves, whichever
     * Channels they are in.
     */
    isGlobal: boolean;
    /**
     * The codes of the Channels (Stores) concerned. For a conflict within one Channel, that
     * Channel. For a conflict between global entities, the Channels they are in, without the
     * default Channel unless they are in no other.
     *
     * For a conflict within the default Channel, only entities which belong to no other
     * Channel are compared, because the default Channel holds every entity.
     */
    channelCodes: string[];
    languageCode: string;
    slug: string;
    entityIds: string[];
}

/**
 * @description
 * Lists the slugs that break the v4 rules that a Product or Collection slug is unique per
 * language in each Store the entity is in, including the global entities a Store with
 * `globalCatalog: ALL` lists, and that global entities are unique among themselves. On a database
 * without owner columns, every entity counts as global, so slugs shared across Channels are
 * reported as global conflicts.
 *
 * This helper only reads: v4 does not change the schema for this rule, and no data has to change
 * for the server to start.
 *
 * Before v4 the slug check only looked at the active channel, and assigning to a channel
 * did not check slugs at all, so an existing database can hold such duplicates. A lookup by
 * a duplicated slug returns one of the matches. In v4 the choice is deterministic (see
 * `SlugValidator.resolveSlug()`), but it is still worth renaming the duplicates.
 *
 * Call it from a migration's `up()` to log the conflicts, or from a script:
 *
 * ```ts
 * const conflicts = await findSlugConflicts(queryRunner);
 * console.log(formatSlugConflicts(conflicts));
 * ```
 *
 * @since 4.0.0
 * @docsCategory migration
 */
export async function findSlugConflicts(queryRunner: QueryRunner): Promise<SlugConflict[]> {
    const esc = (name: string) => getDataSource(queryRunner).driver.escape(name);
    const defaultRows: Array<{ id: string | number }> = await queryRunner.query(
        `SELECT ${esc('id')} FROM ${escTable(queryRunner, qualifiedTableName(queryRunner, 'channel'))}
         WHERE ${esc('code')} = '${DEFAULT_CHANNEL_CODE}'`,
    );
    if (!defaultRows.length) {
        return [];
    }
    const defaultChannelId = String(defaultRows[0].id);
    const tables: SlugTable[] = [
        { entity: 'Product', base: 'product', softDelete: true },
        { entity: 'Collection', base: 'collection', softDelete: false },
    ];
    const conflicts: SlugConflict[] = [];
    // One after the other: a QueryRunner holds a single connection.
    for (const table of tables) {
        const assignments = await findCatalogAssignmentTable(queryRunner, table.base);
        const rows = [
            ...(await readSlugRows(queryRunner, table, assignments)),
            ...(await readImplicitSlugRows(queryRunner, table)),
        ];
        conflicts.push(...findConflictsInRows(table.entity, rows, defaultChannelId));
    }
    return conflicts;
}

interface SlugTable {
    entity: SlugConflict['entity'];
    base: CatalogEntity;
    softDelete: boolean;
}

interface SlugRow {
    id: string | number;
    ownerStoreId?: string | number | null;
    ownerSellerId?: string | number | null;
    channelId: string | number;
    channelCode: string;
    languageCode: string;
    slug: string;
}

/**
 * One row per (entity, translation, channel) for every non-deleted entity with a slug.
 */
async function readSlugRows(
    queryRunner: QueryRunner,
    { base, softDelete }: SlugTable,
    assignments: { table: string; scopeIdColumn: string },
): Promise<SlugRow[]> {
    const esc = (name: string) => getDataSource(queryRunner).driver.escape(name);
    // Tables with the entityPrefix and, on Postgres, the schema of the connection options
    const tbl = (name: string) => escTable(queryRunner, qualifiedTableName(queryRunner, name));
    // Each Store has the id of its Channel, so a Store id finds the Channel's code
    const scopeId = esc(assignments.scopeIdColumn);
    const notDeleted = softDelete ? `AND b.${esc('deletedAt')} IS NULL` : '';
    const owner = (await queryRunner.hasColumn(qualifiedTableName(queryRunner, base), 'ownerStoreId'))
        ? `b.${esc('ownerStoreId')} AS ${esc('ownerStoreId')}, b.${esc('ownerSellerId')} AS ${esc('ownerSellerId')},`
        : '';
    return queryRunner.query(
        `SELECT ${owner} b.${esc('id')} AS ${esc('id')}, j.${scopeId} AS ${esc('channelId')},
                c.${esc('code')} AS ${esc('channelCode')},
                t.${esc('languageCode')} AS ${esc('languageCode')}, t.${esc('slug')} AS ${esc('slug')}
         FROM ${tbl(`${base}_translation`)} t
         INNER JOIN ${tbl(base)} b ON b.${esc('id')} = t.${esc('baseId')}
         ${joinSharedSlugs(queryRunner, base)}
         INNER JOIN ${escTable(queryRunner, assignments.table)} j ON j.${esc(`${base}Id`)} = b.${esc('id')}
         INNER JOIN ${tbl('channel')} c ON c.${esc('id')} = j.${scopeId}
         WHERE t.${esc('slug')} IS NOT NULL ${notDeleted}`,
    );
}

/**
 * The rows for the Stores which hold an entity without an assignment row: its owner Store, and
 * every Store with `globalCatalog: ALL` if the entity is global. Empty on a database which does
 * not have these columns yet.
 */
async function readImplicitSlugRows(
    queryRunner: QueryRunner,
    { base, softDelete }: SlugTable,
): Promise<SlugRow[]> {
    if (
        !(await queryRunner.hasColumn(qualifiedTableName(queryRunner, 'store'), 'globalCatalog')) ||
        !(await queryRunner.hasColumn(qualifiedTableName(queryRunner, base), 'ownerStoreId'))
    ) {
        return [];
    }
    const esc = (name: string) => getDataSource(queryRunner).driver.escape(name);
    const tbl = (name: string) => escTable(queryRunner, qualifiedTableName(queryRunner, name));
    const notDeleted = softDelete ? `AND b.${esc('deletedAt')} IS NULL` : '';
    const [query, parameters] = queryRunner.connection.driver.escapeQueryWithParameters(
        `SELECT b.${esc('id')} AS ${esc('id')}, c.${esc('id')} AS ${esc('channelId')},
                b.${esc('ownerStoreId')} AS ${esc('ownerStoreId')},
                b.${esc('ownerSellerId')} AS ${esc('ownerSellerId')},
                c.${esc('code')} AS ${esc('channelCode')},
                t.${esc('languageCode')} AS ${esc('languageCode')}, t.${esc('slug')} AS ${esc('slug')}
         FROM ${tbl(`${base}_translation`)} t
         INNER JOIN ${tbl(base)} b ON b.${esc('id')} = t.${esc('baseId')}
         ${joinSharedSlugs(queryRunner, base)}
         INNER JOIN ${tbl('store')} s ON s.${esc('id')} = b.${esc('ownerStoreId')}
             OR (b.${esc('ownerStoreId')} IS NULL AND b.${esc('ownerSellerId')} IS NULL
                 AND s.${esc('globalCatalog')} = :all)
         INNER JOIN ${tbl('channel')} c ON c.${esc('id')} = s.${esc('id')}
         WHERE t.${esc('slug')} IS NOT NULL ${notDeleted}`,
        { all: 'ALL' },
    );
    // TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists, so the join to channel gives its code.
    return queryRunner.query(query, parameters);
}

/**
 * Limits the translations `t` to the slugs which more than one entity uses in a language, so that
 * only possible conflicts are read.
 */
function joinSharedSlugs(queryRunner: QueryRunner, base: CatalogEntity): string {
    const esc = (name: string) => getDataSource(queryRunner).driver.escape(name);
    const table = escTable(queryRunner, qualifiedTableName(queryRunner, `${base}_translation`));
    return `INNER JOIN (
             SELECT ${esc('languageCode')}, ${esc('slug')} FROM ${table}
             GROUP BY ${esc('languageCode')}, ${esc('slug')}
             HAVING COUNT(DISTINCT ${esc('baseId')}) > 1
         ) d ON d.${esc('languageCode')} = t.${esc('languageCode')} AND d.${esc('slug')} = t.${esc('slug')}`;
}

/**
 * Finds the conflicts among global entities, grouped by (language, slug), and those within one
 * Channel, grouped by (channel, language, slug). A Channel conflict between global entities only
 * is already a global one, so it is not listed twice. In the default channel, which holds every
 * entity, only entities that belong to no other channel are compared.
 */
function findConflictsInRows(
    entity: SlugConflict['entity'],
    rows: SlugRow[],
    defaultChannelId: string,
): SlugConflict[] {
    const inDefault = (r: SlugRow) => String(r.channelId) === defaultChannelId;
    const isGlobal = (r: SlugRow) => r.ownerStoreId == null && r.ownerSellerId == null;
    const codeOf = (r: SlugRow) => (inDefault(r) ? DEFAULT_CHANNEL_CODE : r.channelCode);
    const inOtherChannel = new Set(rows.filter(r => !inDefault(r)).map(r => String(r.id)));
    const globalIds = new Set(rows.filter(isGlobal).map(r => String(r.id)));

    const globalConflicts = groupRows(rows.filter(isGlobal), r => [r.languageCode, r.slug]).map(group => {
        const otherCodes = group.rows.filter(r => !inDefault(r)).map(codeOf);
        const channelCodes = otherCodes.length
            ? [...new Set(otherCodes)].sort((a, b) => a.localeCompare(b))
            : [DEFAULT_CHANNEL_CODE];
        return { ...group, isGlobal: true, channelCodes };
    });
    const channelConflicts = groupRows(
        // An entity which is also in another channel is compared there instead of in the default one
        rows.filter(r => !inDefault(r) || !inOtherChannel.has(String(r.id))),
        r => [String(r.channelId), r.languageCode, r.slug],
    )
        .filter(group => !group.entityIds.every(id => globalIds.has(id)))
        .map(group => ({ ...group, isGlobal: false, channelCodes: [codeOf(group.rows[0])] }));

    return [...globalConflicts, ...channelConflicts].map(
        ({ rows: groupedRows, entityIds, isGlobal: global, channelCodes }) => ({
            entity,
            isGlobal: global,
            channelCodes,
            languageCode: groupedRows[0].languageCode,
            slug: groupedRows[0].slug,
            entityIds,
        }),
    );
}

/**
 * Groups the rows by the key and returns the groups with more than one entity.
 */
function groupRows(
    rows: SlugRow[],
    keyOf: (row: SlugRow) => string[],
): Array<{ rows: SlugRow[]; entityIds: string[] }> {
    const groups = new Map<string, SlugRow[]>();
    for (const row of rows) {
        const key = keyOf(row).join('\u0000');
        groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    return [...groups.values()]
        .map(grouped => ({
            rows: grouped,
            entityIds: [...new Set(grouped.map(r => String(r.id)))].sort((a, b) =>
                a.localeCompare(b, undefined, { numeric: true }),
            ),
        }))
        .filter(group => group.entityIds.length > 1);
}

/**
 * @description
 * Formats the output of {@link findSlugConflicts} for a log.
 *
 * @since 4.0.0
 * @docsCategory migration
 */
export function formatSlugConflicts(conflicts: SlugConflict[]): string {
    if (!conflicts.length) {
        return 'No slug conflicts found.';
    }
    const lines = conflicts.map(
        c =>
            `${c.entity} slug "${c.slug}" (${c.languageCode}) ${c.isGlobal ? 'between global entities ' : ''}` +
            `in channel ${c.channelCodes.join(', ')}: ids ${c.entityIds.join(', ')}`,
    );
    return [`${conflicts.length} slug conflict(s) found:`, ...lines].join('\n');
}

/**
 * @description
 * One SKU that more than one ProductVariant uses among the variants of Products with the same
 * owner, where v4 requires it to be unique.
 *
 * @since 4.0.0
 * @docsCategory migration
 */
export interface SkuConflict {
    /** True if the Products are global ones. */
    isGlobal: boolean;
    /** The id of the Store which owns the Products, or null. */
    ownerStoreId: string | null;
    /** The code of the Store which owns the Products, or null. */
    ownerStoreCode: string | null;
    /** The id of the Seller which owns the Products, or null. */
    ownerSellerId: string | null;
    sku: string;
    variantIds: string[];
}

/**
 * @description
 * Lists the SKUs that break the v4 rule that a ProductVariant's SKU is unique per owner: among the
 * variants of global Products, and among those of each Store's and each Seller's Products. Deleted
 * variants and Products, and empty SKUs, are ignored. SKUs are compared as the database compares
 * them, which on MySQL and MariaDB usually ignores case, as the check in v4 does.
 *
 * Before v4 SKUs did not have to be unique, so an existing database can hold such duplicates.
 * They keep their SKU, and can be edited as long as the SKU is not changed, but no other variant
 * of the same owner can take it. Call it after {@link migrateStoreCatalog}, which sets the owners:
 *
 * ```ts
 * const conflicts = await findSkuConflicts(queryRunner);
 * console.log(formatSkuConflicts(conflicts));
 * ```
 *
 * This helper only reads.
 *
 * @since 4.0.0
 * @docsCategory migration
 */
export async function findSkuConflicts(queryRunner: QueryRunner): Promise<SkuConflict[]> {
    const esc = (name: string) => getDataSource(queryRunner).driver.escape(name);
    const tbl = (name: string) => escTable(queryRunner, qualifiedTableName(queryRunner, name));
    const owner = (await queryRunner.hasColumn(qualifiedTableName(queryRunner, 'product'), 'ownerStoreId'))
        ? { store: `p.${esc('ownerStoreId')}`, seller: `p.${esc('ownerSellerId')}` }
        : { store: 'NULL', seller: 'NULL' };
    const variants = `FROM ${tbl('product_variant')} v
         INNER JOIN ${tbl('product')} p ON p.${esc('id')} = v.${esc('productId')}
         WHERE v.${esc('deletedAt')} IS NULL AND p.${esc('deletedAt')} IS NULL AND v.${esc('sku')} <> ''`;
    const groups: Array<{
        ownerStoreId: string | number | null;
        ownerSellerId: string | number | null;
        sku: string;
    }> = await queryRunner.query(
        `SELECT ${owner.store} AS ${esc('ownerStoreId')}, ${owner.seller} AS ${esc('ownerSellerId')},
                MIN(v.${esc('sku')}) AS ${esc('sku')}
         ${variants}
         GROUP BY ${owner.store}, ${owner.seller}, v.${esc('sku')}
         HAVING COUNT(*) > 1`,
    );
    const storeCodes = new Map<string, string>(
        (
            await queryRunner.query(`SELECT ${esc('id')} AS ${esc('id')}, ${esc('code')} AS ${esc('code')}
                 FROM ${tbl('store')}`)
        ).map((row: { id: unknown; code: string }) => [String(row.id), row.code]),
    );
    const conflicts: SkuConflict[] = [];
    // One after the other: a QueryRunner holds a single connection.
    for (const group of groups) {
        const ownerStoreId = group.ownerStoreId == null ? null : String(group.ownerStoreId);
        const ownerSellerId = group.ownerSellerId == null ? null : String(group.ownerSellerId);
        const [query, parameters] = queryRunner.connection.driver.escapeQueryWithParameters(
            `SELECT v.${esc('id')} AS ${esc('id')} ${variants} AND v.${esc('sku')} = :sku
             AND ${ownerStoreId == null ? `${owner.store} IS NULL` : `${owner.store} = :ownerStoreId`}
             AND ${ownerSellerId == null ? `${owner.seller} IS NULL` : `${owner.seller} = :ownerSellerId`}`,
            { sku: group.sku, ownerStoreId, ownerSellerId },
        );
        const ids: Array<{ id: unknown }> = await queryRunner.query(query, parameters);
        conflicts.push({
            isGlobal: ownerStoreId == null && ownerSellerId == null,
            ownerStoreId,
            ownerStoreCode: ownerStoreId == null ? null : (storeCodes.get(ownerStoreId) ?? null),
            ownerSellerId,
            sku: group.sku,
            variantIds: ids
                .map(row => String(row.id))
                .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
        });
    }
    return conflicts.sort((a, b) => a.sku.localeCompare(b.sku));
}

/**
 * @description
 * Formats the output of {@link findSkuConflicts} for a log.
 *
 * @since 4.0.0
 * @docsCategory migration
 */
export function formatSkuConflicts(conflicts: SkuConflict[]): string {
    if (!conflicts.length) {
        return 'No SKU conflicts found.';
    }
    const ownerOf = (c: SkuConflict) =>
        c.isGlobal
            ? 'between global products'
            : c.ownerStoreId != null
              ? `in Store ${c.ownerStoreCode ?? c.ownerStoreId}`
              : `of Seller ${c.ownerSellerId ?? ''}`;
    const lines = conflicts.map(c => `SKU "${c.sku}" ${ownerOf(c)}: variant ids ${c.variantIds.join(', ')}`);
    return [`${conflicts.length} SKU conflict(s) found:`, ...lines].join('\n');
}
