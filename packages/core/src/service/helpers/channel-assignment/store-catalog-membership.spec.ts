import { Type } from '@vendure/common/lib/shared-types';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../../config/config-helpers';
import { AutoIncrementIdStrategy } from '../../../config/entity/auto-increment-id-strategy';
import { coreEntitiesMap } from '../../../entity/entities';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { setEntityIdStrategy } from '../../../entity/set-entity-id-strategy';
import { StoreGlobalCatalog } from '../../../entity/store/store.entity';

import { StoreCatalogCondition, storeCatalogCondition } from './store-catalog-membership';

/**
 * A Store's condition, given the Store's `globalCatalog`, leaves out the read of the Store's row,
 * and selects the same entities as the condition which reads it.
 */
describe('storeCatalogCondition() with a known globalCatalog', () => {
    let dataSource: DataSource;
    const conditions: StoreCatalogCondition[] = ['member', 'listed', 'offered', 'implicit'];
    // Store 1 sells the whole global catalog, Store 2 only what it selects
    const stores = [
        { id: 1, globalCatalog: StoreGlobalCatalog.ALL },
        { id: 2, globalCatalog: StoreGlobalCatalog.SELECTED },
    ];

    beforeAll(async () => {
        await ensureConfigLoaded();
        const entities = Object.values(coreEntitiesMap) as Array<Type<any>>;
        setEntityIdStrategy(new AutoIncrementIdStrategy(), entities);
        // Only the metadata of the core entities is used: the tables have just the columns which
        // the conditions read
        dataSource = new DataSource({ type: 'sqljs', entities });
        await dataSource.initialize();
        const q = (sql: string) => dataSource.query(sql);
        await q(`CREATE TABLE "store" ("id" integer PRIMARY KEY, "globalCatalog" varchar)`);
        await q(
            `CREATE TABLE "product" ("id" integer PRIMARY KEY, "enabled" boolean, "deletedAt" datetime, ` +
                `"ownerStoreId" integer, "ownerSellerId" integer)`,
        );
        await q(
            `CREATE TABLE "product_variant" ("id" integer PRIMARY KEY, "productId" integer, "enabled" boolean, ` +
                `"deletedAt" datetime)`,
        );
        await q(`CREATE TABLE "product_store" ("productId" integer, "storeId" integer, "enabled" boolean)`);
        await q(
            `CREATE TABLE "listing" ("id" integer PRIMARY KEY, "productVariantId" integer, "storeId" integer, ` +
                `"sellerId" integer, "status" varchar)`,
        );
        for (const { id, globalCatalog } of stores) {
            await q(`INSERT INTO "store" ("id", "globalCatalog") VALUES (${id}, '${globalCatalog}')`);
        }
        // A global Product, one owned by each Store, and a global one which Store 2 selects
        const products = [
            { id: 1, ownerStoreId: 'NULL' },
            { id: 2, ownerStoreId: '1' },
            { id: 3, ownerStoreId: '2' },
            { id: 4, ownerStoreId: 'NULL' },
        ];
        for (const { id, ownerStoreId } of products) {
            await q(
                `INSERT INTO "product" ("id", "enabled", "ownerStoreId") VALUES (${id}, 1, ${ownerStoreId})`,
            );
            await q(`INSERT INTO "product_variant" ("id", "productId", "enabled") VALUES (${id}, ${id}, 1)`);
        }
        // Store 2 selects the variant of Product 4 too, and a Seller sells the global variant 1 there
        await q(`INSERT INTO "listing" VALUES (1, 4, 2, NULL, 'APPROVED'), (2, 1, 2, 7, 'APPROVED')`);
        await q(`INSERT INTO "product_store" ("productId", "storeId", "enabled") VALUES (4, 2, 1)`);
    });

    afterAll(async () => {
        await dataSource?.destroy();
    });

    async function idsOf(
        entity: Type<Product | ProductVariant>,
        storeId: number,
        condition: StoreCatalogCondition,
        globalCatalog?: StoreGlobalCatalog,
    ) {
        const qb = dataSource.getRepository(entity).createQueryBuilder('e').select('e.id', 'id');
        qb.where(storeCatalogCondition(qb, entity, 'e', storeId, condition, globalCatalog) as string);
        const sql = qb.getQuery();
        const rows: Array<{ id: number }> = await qb.orderBy('e.id').getRawMany();
        return { sql, ids: rows.map(row => Number(row.id)) };
    }

    for (const entity of [Product, ProductVariant]) {
        for (const { id: storeId, globalCatalog } of stores) {
            for (const condition of conditions) {
                it(`${entity.name} ${condition} in a ${globalCatalog} Store`, async () => {
                    const read = await idsOf(entity, storeId, condition);
                    const known = await idsOf(entity, storeId, condition, globalCatalog);

                    expect(read.sql).toMatch(/globalCatalog/);
                    expect(known.sql).not.toMatch(/globalCatalog/);
                    expect(known.ids).toEqual(read.ids);
                });
            }
        }
    }

    it('has the global Products in the ALL Store, and in the SELECTED Store when selected or sold by a Seller', async () => {
        expect((await idsOf(Product, 1, 'member', StoreGlobalCatalog.ALL)).ids).toEqual([1, 2, 4]);
        expect((await idsOf(Product, 2, 'member', StoreGlobalCatalog.SELECTED)).ids).toEqual([1, 3, 4]);
        expect((await idsOf(Product, 2, 'listed', StoreGlobalCatalog.SELECTED)).ids).toEqual([3, 4]);
    });
});
