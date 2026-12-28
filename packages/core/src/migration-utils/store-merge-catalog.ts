import { AssortmentMode, ListingStatus } from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { chunk } from '@vendure/common/lib/shared-utils';

import { IN_LIST_CHUNK_SIZE } from '../connection/in-list-chunk-size';
import { storeCatalogCondition } from '../connection/scope/store-catalog-membership';
import { CollectionTranslation } from '../entity/collection/collection-translation.entity';
import { Collection } from '../entity/collection/collection.entity';
import { Market } from '../entity/market/market.entity';
import { ProductVariant } from '../entity/product-variant/product-variant.entity';
import { Product } from '../entity/product/product.entity';
import { SalesChannel } from '../entity/sales-channel/sales-channel.entity';

import { escTable, getExplicitIdClauses } from './migration-sql';
import { StoreMergeRun } from './store-merge-run';
import { Junction, normalizeId as norm } from './store-merge-utils';

type CatalogKind = 'products' | 'variants' | 'collections';

/** What each merged Store listed before the merge, by Store id. @internal */
export type CatalogSnapshot = Map<string, Record<CatalogKind, Set<string>>>;

/** The table of the Store rows of each kind of catalog entity, and how a row lists the entity. */
const ROWS: Record<
    CatalogKind,
    { entity: Type<any>; table: string; key: string; listed: string; offSale: string; shopOnly?: boolean }
> = {
    products: { entity: Product, table: 'product_store', key: 'productId', listed: 'TRUE', offSale: 'FALSE' },
    collections: {
        entity: Collection,
        table: 'collection_store',
        key: 'collectionId',
        listed: 'TRUE',
        offSale: 'FALSE',
    },
    variants: {
        entity: ProductVariant,
        table: 'listing',
        key: 'productVariantId',
        listed: `'${ListingStatus.LISTED}'`,
        offSale: `'${ListingStatus.PAUSED}'`,
        shopOnly: true,
    },
};

/**
 * The catalog part of a merge: the Store rows (ProductStore, CollectionStore and Listing) of the
 * sources move to the target, the target then lists the union of what the merged Stores listed,
 * and each Market (markets mode) or SalesChannel (salesChannels mode) excludes what its old Store
 * did not list.
 *
 * @internal
 */
export class StoreMergeCatalog {
    constructor(private readonly merge: StoreMergeRun) {}

    private get sql() {
        return this.merge.sql;
    }

    private get catalog() {
        return this.merge.result.catalog;
    }

    async snapshot(): Promise<CatalogSnapshot> {
        const snapshot: CatalogSnapshot = new Map();
        for (const store of this.merge.stores) {
            snapshot.set(norm(store.id), {
                products: await this.listedIds('products', store.id),
                variants: await this.listedIds('variants', store.id),
                collections: await this.listedIds('collections', store.id),
            });
        }
        return snapshot;
    }

    /** The ids of the entities the Store lists, see `storeCatalogCondition()`. Deleted ones are left out. */
    private async listedIds(kind: CatalogKind, storeId: ID): Promise<Set<string>> {
        const { entity } = ROWS[kind];
        const manager = this.merge.queryRunner.manager;
        const qb = manager.getRepository(entity).createQueryBuilder('entity').select('entity.id', 'id');
        if (manager.connection.getMetadata(entity).findColumnWithPropertyName('deletedAt')) {
            qb.where('entity.deletedAt IS NULL');
        }
        const listed = storeCatalogCondition(qb, entity, 'entity', storeId, 'listed');
        if (!listed) {
            throw new Error(`mergeStores: ${entity.name} has no Store assignment entity`);
        }
        const rows: Array<{ id: ID }> = await qb.andWhere(listed).getRawMany();
        return new Set(rows.map(r => norm(r.id)));
    }

    /** The sources' rows move to the target. Where the target has a row for the entity, it wins. */
    async moveRows(): Promise<void> {
        const { esc, tbl } = this.sql;
        const { targetId } = this.merge;
        const rows = this.catalog.rows;
        for (const kind of ['products', 'collections'] as const) {
            const { table, key } = ROWS[kind];
            for (const source of this.merge.sources) {
                rows.duplicates += await this.merge.exec(
                    table,
                    `DELETE FROM ${tbl(table)} WHERE ${esc('storeId')} = :sourceId AND ${esc(key)} IN (
                         SELECT x.${esc(key)} FROM (SELECT ${esc(key)} FROM ${tbl(table)} WHERE ${esc('storeId')} = :targetId) x)`,
                    { sourceId: source.id, targetId },
                );
                rows.moved += await this.merge.exec(
                    table,
                    `UPDATE ${tbl(table)} SET ${esc('storeId')} = :targetId WHERE ${esc('storeId')} = :sourceId`,
                    { sourceId: source.id, targetId },
                );
            }
        }
        // A Listing is unique per variant, Store and Seller: the shop's own and each Seller's
        const listings = await this.sql.rows<{
            id: ID;
            productVariantId: ID;
            storeId: ID;
            sellerId: ID | null;
        }>(
            `SELECT ${this.merge.cols('l', ['id', 'productVariantId', 'storeId', 'sellerId'])} FROM ${tbl('listing')} l
             WHERE l.${esc('storeId')} IN (:...ids) ORDER BY l.${esc('id')}`,
            { ids: this.merge.allIds },
        );
        const order = (storeId: ID) => this.merge.stores.findIndex(s => norm(s.id) === norm(storeId));
        listings.sort((a, b) => order(a.storeId) - order(b.storeId));
        const seen = new Set<string>();
        const toDelete: ID[] = [];
        const toMove: ID[] = [];
        for (const listing of listings) {
            const key = `${norm(listing.productVariantId)}:${norm(listing.sellerId)}`;
            if (seen.has(key)) {
                toDelete.push(listing.id);
            } else {
                seen.add(key);
                if (norm(listing.storeId) !== norm(targetId)) {
                    toMove.push(listing.id);
                }
            }
        }
        for (const idChunk of chunk(toDelete, IN_LIST_CHUNK_SIZE)) {
            rows.duplicates += await this.merge.exec(
                'listing',
                `DELETE FROM ${tbl('listing')} WHERE ${esc('id')} IN (:...ids)`,
                { ids: idChunk },
            );
        }
        for (const idChunk of chunk(toMove, IN_LIST_CHUNK_SIZE)) {
            rows.moved += await this.merge.exec(
                'listing',
                `UPDATE ${tbl('listing')} SET ${esc('storeId')} = :targetId WHERE ${esc('id')} IN (:...ids)`,
                { targetId, ids: idChunk },
            );
        }
    }

    /**
     * Once the rows and the owners have moved: the target lists the union of what the merged Stores
     * listed, as an `ALL_EXCEPT` Store when any of them was one, and the exclusions keep each Market or
     * SalesChannel to what its old Store listed.
     */
    async reconcile(before: CatalogSnapshot): Promise<void> {
        const { esc, tbl } = this.sql;
        const { target, targetId } = this.merge;
        const globalCatalog = this.merge.stores.some(s => s.globalCatalog === AssortmentMode.ALL_EXCEPT)
            ? AssortmentMode.ALL_EXCEPT
            : AssortmentMode.ONLY;
        this.catalog.globalCatalog = globalCatalog;
        if (globalCatalog !== target.globalCatalog) {
            await this.merge.exec(
                'store',
                `UPDATE ${tbl('store')} SET ${esc('globalCatalog')} = :globalCatalog WHERE ${esc('id')} = :id`,
                { globalCatalog, id: targetId },
            );
        }
        const union = {} as Record<CatalogKind, Set<string>>;
        for (const kind of ['products', 'variants', 'collections'] as const) {
            union[kind] = new Set([...before.values()].flatMap(listed => [...listed[kind]]));
            await this.listInTarget(kind, union[kind]);
        }
        this.catalog.widenedCollections = await this.collectionNames(
            [...union.collections].filter(id =>
                [...before.values()].some(listed => !listed.collections.has(id)),
            ),
        );
        await this.writeExclusions(before, union);
    }

    /** Lists exactly `ids` in the target, by changing or writing its rows. */
    private async listInTarget(kind: CatalogKind, ids: Set<string>): Promise<void> {
        const { esc, tbl } = this.sql;
        const { table, key, listed, offSale, shopOnly } = ROWS[kind];
        const { targetId } = this.merge;
        const now = await this.listedIds(kind, targetId);
        const missing = [...ids].filter(id => !now.has(id));
        const extra = [...now].filter(id => !ids.has(id));
        if (!missing.length && !extra.length) {
            return;
        }
        const shop = shopOnly ? ` AND ${esc('sellerId')} IS NULL` : '';
        const rows = await this.sql.rows<{ id: ID }>(
            `SELECT ${esc(key)} AS ${esc('id')} FROM ${tbl(table)} WHERE ${esc('storeId')} = :targetId${shop}`,
            { targetId },
        );
        const hasRow = new Set(rows.map(r => norm(r.id)));
        const column = shopOnly ? 'status' : 'enabled';
        for (const [values, value] of [
            [missing, listed],
            [extra, offSale],
        ] as const) {
            for (const idChunk of chunk(
                values.filter(id => hasRow.has(id)),
                IN_LIST_CHUNK_SIZE,
            )) {
                this.catalog.rows.changed += await this.merge.exec(
                    table,
                    `UPDATE ${tbl(table)} SET ${esc(column)} = ${value} WHERE ${esc('storeId')} = :targetId${shop} AND ${esc(key)} IN (:...ids)`,
                    { targetId, ids: idChunk },
                );
            }
            const ids_ = shopOnly
                ? await getExplicitIdClauses(this.merge.queryRunner, this.sql.qualified(table))
                : undefined;
            for (const idChunk of chunk(
                values.filter(id => !hasRow.has(id)),
                200,
            )) {
                const parameters: Record<string, unknown> = { targetId };
                const tuples = idChunk.map((id, i) => {
                    parameters[`v${i}`] = id;
                    return ids_
                        ? `(${ids_.select}:v${i}, :targetId, ${value})`
                        : `(:v${i}, :targetId, ${value})`;
                });
                this.catalog.rows.written += await this.merge.exec(
                    table,
                    `INSERT INTO ${tbl(table)} (${ids_ ? ids_.columns : ''}${esc(key)}, ${esc('storeId')}, ${esc(column)}) VALUES ${tuples.join(', ')}`,
                    parameters,
                );
            }
        }
        const after = await this.listedIds(kind, targetId);
        if (after.size !== ids.size || [...ids].some(id => !after.has(id))) {
            throw new Error(
                `mergeStores: the merged Store does not list the union of the ${kind} of the merged Stores.`,
            );
        }
    }

    /** Each Market (markets mode) or open SalesChannel (salesChannels mode) excludes what its old Store did not list. */
    private async writeExclusions(
        before: CatalogSnapshot,
        union: Record<CatalogKind, Set<string>>,
    ): Promise<void> {
        const { esc, tbl } = this.sql;
        const productOf = new Map<string, string>();
        for (const idChunk of chunk([...union.variants], IN_LIST_CHUNK_SIZE)) {
            const rows = await this.sql.rows<{ id: ID; productId: ID }>(
                `SELECT ${esc('id')} AS ${esc('id')}, ${esc('productId')} AS ${esc('productId')} FROM ${tbl('product_variant')} WHERE ${esc('id')} IN (:...ids)`,
                { ids: idChunk },
            );
            rows.forEach(r => productOf.set(norm(r.id), norm(r.productId)));
        }
        const exclusions = this.catalog.exclusions;
        const markets = this.merge.options.mode === 'markets';
        const junctions: { products: Junction; variants: Junction } = markets
            ? {
                  products: this.merge.junction(Market, 'assortmentProducts'),
                  variants: this.merge.junction(Market, 'assortmentVariants'),
              }
            : {
                  products: this.merge.junction(SalesChannel, 'assortmentProducts'),
                  variants: this.merge.junction(SalesChannel, 'assortmentVariants'),
              };
        for (const store of this.merge.stores) {
            const listed = before.get(norm(store.id));
            if (!listed) {
                continue;
            }
            const products = [...union.products].filter(id => !listed.products.has(id));
            const variants = [...union.variants].filter(
                id => !listed.variants.has(id) && listed.products.has(productOf.get(id) ?? ''),
            );
            if (!products.length && !variants.length) {
                continue;
            }
            const holders = markets
                ? (this.merge.marketsOf.get(norm(store.id)) ?? [])
                : (this.merge.salesChannelsOf.get(norm(store.id)) ?? []).filter(
                      c => c.assortment === 'ALL_EXCEPT',
                  );
            for (const holder of holders) {
                const p = await this.merge.insertPairs(
                    junctions.products,
                    products.map(id => [holder.id, id]),
                );
                const v = await this.merge.insertPairs(
                    junctions.variants,
                    variants.map(id => [holder.id, id]),
                );
                if (markets) {
                    exclusions.marketProducts += p;
                    exclusions.marketVariants += v;
                } else {
                    exclusions.salesChannelProducts += p;
                    exclusions.salesChannelVariants += v;
                }
            }
        }
    }

    private async collectionNames(ids: string[]): Promise<string[]> {
        if (!ids.length) {
            return [];
        }
        const { esc } = this.sql;
        const table = escTable(
            this.merge.queryRunner,
            this.merge.queryRunner.connection.getMetadata(CollectionTranslation).tablePath,
        );
        const rows = await this.sql.rows<{ baseId: ID; slug: string; languageCode: string }>(
            `SELECT ${esc('baseId')} AS ${esc('baseId')}, ${esc('slug')} AS ${esc('slug')}, ${esc('languageCode')} AS ${esc('languageCode')}
             FROM ${table} WHERE ${esc('baseId')} IN (:...ids) ORDER BY ${esc('languageCode')}`,
            { ids },
        );
        return ids
            .map(id => rows.find(r => norm(r.baseId) === id)?.slug ?? id)
            .sort((a, b) => a.localeCompare(b));
    }
}
