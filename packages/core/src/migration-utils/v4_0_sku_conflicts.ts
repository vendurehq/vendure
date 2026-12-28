import { QueryRunner } from 'typeorm';

import { MigrationSql, qualifiedTableName } from './migration-sql';
import { isStoreCatalogConversionPending } from './v4_0_stores_catalog_convert';

/**
 * @description
 * One SKU that more than one ProductVariant uses among the variants of Products with the same
 * owner, where v4 requires it to be unique.
 *
 * @since 4.0.0
 * @docsCategory migration
 */
export interface SkuConflict {
    /** True if the Products are global: neither a Store nor a Seller owns them. */
    isGlobal: boolean;
    /** The id of the Store which owns the Products, or null if they are global or a Seller's. */
    ownerStoreId: string | null;
    /** The code of that Store, or null. */
    ownerStoreCode: string | null;
    /** The id of the Seller which owns the Products, or null if they are global or a Store's. */
    ownerSellerId: string | null;
    /**
     * The SKU. Where the database ignores case, variants whose SKUs differ only in case are in the
     * same conflict, and this is one of their SKUs.
     */
    sku: string;
    /** The ids of the ProductVariants which use the SKU, in ascending order. */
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
 * @example
 * ```ts
 * import { findSkuConflicts, formatSkuConflicts, migrateStoreCatalog } from '\@vendure/core/upgrade';
 *
 * export class V4StoreCatalog1700000000000 implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<void> {
 *         await migrateStoreCatalog(queryRunner);
 *         // e.g. "1 SKU conflict(s) found:
 *         //       SKU "TSHIRT" between global products: variant ids 4, 5"
 *         console.log(formatSkuConflicts(await findSkuConflicts(queryRunner)));
 *     }
 *
 *     public async down(queryRunner: QueryRunner): Promise<void> {}
 * }
 * ```
 *
 * This helper only reads.
 *
 * @since 4.0.0
 * @docsCategory migration
 */
export async function findSkuConflicts(queryRunner: QueryRunner): Promise<SkuConflict[]> {
    const { esc, tbl } = new MigrationSql(queryRunner);
    if (!(await hasProductOwners(queryRunner))) {
        throw new Error(
            'findSkuConflicts() needs the owners of the Products. Call it after migrateStoreCatalog().',
        );
    }
    const owner = { store: `p.${esc('ownerStoreId')}`, seller: `p.${esc('ownerSellerId')}` };
    const variants = `FROM ${tbl('product_variant')} v
         INNER JOIN ${tbl('product')} p ON p.${esc('id')} = v.${esc('productId')}`;
    const live = `v.${esc('deletedAt')} IS NULL AND p.${esc('deletedAt')} IS NULL AND v.${esc('sku')} <> ''`;
    const sameOwner = (value: string, column: string) =>
        `(${value} = g.${esc(column)} OR (${value} IS NULL AND g.${esc(column)} IS NULL))`;
    // The duplicated SKUs per owner, joined back to their variants: g.sku names the group, and the
    // variants match it as the database compares SKUs
    const rows: Array<{
        id: string | number;
        ownerStoreId: string | number | null;
        ownerSellerId: string | number | null;
        ownerStoreCode: string | null;
        sku: string;
    }> = await queryRunner.query(
        `SELECT v.${esc('id')} AS ${esc('id')}, g.${esc('ownerStoreId')} AS ${esc('ownerStoreId')},
                g.${esc('ownerSellerId')} AS ${esc('ownerSellerId')}, s.${esc('code')} AS ${esc('ownerStoreCode')},
                g.${esc('sku')} AS ${esc('sku')}
         ${variants}
         INNER JOIN (
             SELECT ${owner.store} AS ${esc('ownerStoreId')}, ${owner.seller} AS ${esc('ownerSellerId')},
                    MIN(v.${esc('sku')}) AS ${esc('sku')}
             ${variants} WHERE ${live}
             GROUP BY ${owner.store}, ${owner.seller}, v.${esc('sku')}
             HAVING COUNT(*) > 1
         ) g ON v.${esc('sku')} = g.${esc('sku')}
             AND ${sameOwner(owner.store, 'ownerStoreId')} AND ${sameOwner(owner.seller, 'ownerSellerId')}
         LEFT JOIN ${tbl('store')} s ON s.${esc('id')} = g.${esc('ownerStoreId')}
         WHERE ${live}`,
    );
    const conflicts = new Map<string, SkuConflict>();
    for (const row of rows) {
        const ownerStoreId = row.ownerStoreId == null ? null : String(row.ownerStoreId);
        const ownerSellerId = row.ownerSellerId == null ? null : String(row.ownerSellerId);
        const key = JSON.stringify([ownerStoreId, ownerSellerId, row.sku]);
        const conflict = conflicts.get(key) ?? {
            isGlobal: ownerStoreId == null && ownerSellerId == null,
            ownerStoreId,
            ownerStoreCode: row.ownerStoreCode ?? null,
            ownerSellerId,
            sku: row.sku,
            variantIds: [],
        };
        conflict.variantIds.push(String(row.id));
        conflicts.set(key, conflict);
    }
    for (const conflict of conflicts.values()) {
        conflict.variantIds.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }
    return [...conflicts.values()].sort((a, b) => a.sku.localeCompare(b.sku));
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

/**
 * Whether the Products have their owners, which {@link findSkuConflicts} needs: the owner columns
 * exist, and {@link migrateStoreCatalog} has converted the catalog.
 *
 * @internal
 */
export async function hasProductOwners(queryRunner: QueryRunner): Promise<boolean> {
    return (
        (await queryRunner.hasColumn(qualifiedTableName(queryRunner, 'product'), 'ownerStoreId')) &&
        !(await isStoreCatalogConversionPending(queryRunner))
    );
}
