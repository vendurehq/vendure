import { DataSource, QueryRunner } from 'typeorm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ensureConfigLoaded } from '../config/config-helpers';
import { AutoIncrementIdStrategy } from '../config/entity/auto-increment-id-strategy';
import { initializeDataSource } from '../connection/initialize-data-source';
import { coreEntitiesMap } from '../entity/entities';
import { setEntityIdStrategy } from '../entity/set-entity-id-strategy';

import { SELLER_CHANNEL_TABLE } from './seller-channel-record';
import {
    classifySellerChannel,
    convertSellerChannels,
    resolveSellerChannelKind,
    SellerChannelSignals,
} from './v4_0_seller_channels';

// A Seller of a marketplace: its own Seller, every variant in it and the default Channel only,
// seller Orders, and no storefront of its own
const seller: SellerChannelSignals = {
    ownSeller: true,
    variants: 3,
    twoChannelShape: true,
    sellerOrders: 2,
    storefrontOrders: 0,
    ownCustomers: 0,
};

describe('classifySellerChannel()', () => {
    it('detects a pure Seller', () => {
        expect(classifySellerChannel(seller)).toBe('seller');
    });

    it('detects a Seller with storefront Orders of its own as a "Seller + Store"', () => {
        expect(classifySellerChannel({ ...seller, storefrontOrders: 1, ownCustomers: 1 })).toBe(
            'seller-and-store',
        );
    });

    it('detects a Channel with the two-Channel shape but Customers of its own as a Store', () => {
        expect(classifySellerChannel({ ...seller, ownCustomers: 4 })).toBe('store');
    });

    it('detects a Channel whose Seller differs from the default but has no seller Orders as a Store', () => {
        expect(classifySellerChannel({ ...seller, sellerOrders: 0 })).toBe('store');
    });

    it('never makes a Seller of a Channel with the Seller of the default Channel', () => {
        expect(classifySellerChannel({ ...seller, ownSeller: false })).toBe('store');
    });

    it('detects a Channel whose variants are also in other Channels as a Store', () => {
        expect(classifySellerChannel({ ...seller, twoChannelShape: false })).toBe('store');
    });
});

describe('resolveSellerChannelKind()', () => {
    const base = { code: 'bobs-parts', detectedKind: 'seller' as const, ownSeller: true };

    it('takes the detected kind without an override', () => {
        expect(resolveSellerChannelKind(base)).toBe('seller');
    });

    it('takes the override of the sellerChannels option', () => {
        expect(resolveSellerChannelKind({ ...base, override: 'store' })).toBe('store');
        expect(
            resolveSellerChannelKind({ ...base, detectedKind: 'store', override: 'seller-and-store' }),
        ).toBe('seller-and-store');
    });

    it('keeps the kind which an earlier run converted the Channel to', () => {
        expect(resolveSellerChannelKind({ ...base, detectedKind: 'store', recorded: 'seller' })).toBe(
            'seller',
        );
        expect(resolveSellerChannelKind({ ...base, override: 'seller', recorded: 'seller' })).toBe('seller');
    });

    it('refuses an override of the kind which an earlier run converted the Channel to', () => {
        expect(() => resolveSellerChannelKind({ ...base, override: 'store', recorded: 'seller' })).toThrow(
            "an earlier run converted it to 'seller', which can't be changed",
        );
    });

    it('refuses to make a Seller once the v3 tables are gone', () => {
        expect(() =>
            resolveSellerChannelKind({
                ...base,
                detectedKind: 'store',
                override: 'seller',
                detectable: false,
            }),
        ).toThrow('the v3 table product_variant_channels_channel, which the conversion reads, is gone');
        expect(
            resolveSellerChannelKind({
                ...base,
                detectedKind: 'store',
                override: 'store',
                detectable: false,
            }),
        ).toBe('store');
    });

    it('refuses to make a Seller of a Channel without a Seller of its own', () => {
        expect(() =>
            resolveSellerChannelKind({
                ...base,
                detectedKind: 'store',
                override: 'seller',
                ownSeller: false,
            }),
        ).toThrow('"bobs-parts" can\'t be a Seller');
        expect(
            resolveSellerChannelKind({ ...base, detectedKind: 'store', override: 'store', ownSeller: false }),
        ).toBe('store');
    });
});

describe('convertSellerChannels() edge cases', () => {
    let dataSource: DataSource;
    let queryRunner: QueryRunner;

    const entities = Object.values(coreEntitiesMap) as any[];

    beforeAll(async () => {
        await ensureConfigLoaded();
        setEntityIdStrategy(new AutoIncrementIdStrategy(), entities);
    }, 30_000);

    beforeEach(async () => {
        dataSource = new DataSource({
            type: 'better-sqlite3',
            database: ':memory:',
            entities,
        });
        await dataSource.initialize();
        queryRunner = dataSource.createQueryRunner();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await queryRunner?.release();
        if (dataSource?.isInitialized) {
            await dataSource.destroy();
        }
    });

    async function createSellerConversionSchema(options: { uuidIds?: boolean } = {}) {
        const idCol = options.uuidIds
            ? `"id" varchar(36) PRIMARY KEY NOT NULL`
            : `"id" integer PRIMARY KEY AUTOINCREMENT`;
        const fkCol = options.uuidIds ? `varchar(36)` : `integer`;
        await queryRunner.query(
            `CREATE TABLE "channel" (${idCol}, "code" varchar NOT NULL, "sellerId" ${fkCol})`,
        );
        await queryRunner.query(
            `CREATE TABLE "store" (${idCol}, "code" varchar NOT NULL, "defaultMarketId" ${fkCol}, "defaultSalesChannelId" ${fkCol})`,
        );
        await queryRunner.query(
            `CREATE TABLE "market" (${idCol}, "code" varchar NOT NULL, "storeId" ${fkCol}, "currencyCode" varchar NOT NULL)`,
        );
        await queryRunner.query(
            `CREATE TABLE "sales_channel" (${idCol}, "code" varchar NOT NULL, "storeId" ${fkCol}, "defaultMarketId" ${fkCol}, "assortment" varchar)`,
        );
        await queryRunner.query(
            `CREATE TABLE "sales_channel_allowed_markets_market" ("salesChannelId" ${fkCol} NOT NULL,
             "marketId" ${fkCol} NOT NULL, PRIMARY KEY ("salesChannelId", "marketId"))`,
        );
        await queryRunner.query(
            `CREATE TABLE "sales_channel_assortment_products_product" ("salesChannelId" ${fkCol} NOT NULL,
             "productId" ${fkCol} NOT NULL, PRIMARY KEY ("salesChannelId", "productId"))`,
        );
        await queryRunner.query(
            `CREATE TABLE "product" (${idCol}, "ownerStoreId" ${fkCol}, "ownerSellerId" ${fkCol})`,
        );
        await queryRunner.query(
            `CREATE TABLE "product_variant" (${idCol}, "productId" ${fkCol} NOT NULL, "deletedAt" datetime)`,
        );
        await queryRunner.query(
            `CREATE TABLE "product_variant_channels_channel" ("productVariantId" ${fkCol} NOT NULL,
             "channelId" ${fkCol} NOT NULL, PRIMARY KEY ("productVariantId", "channelId"))`,
        );
        await queryRunner.query(
            `CREATE TABLE "facet" (${idCol}, "ownerStoreId" ${fkCol}, "ownerSellerId" ${fkCol})`,
        );
        await queryRunner.query(
            `CREATE TABLE "facet_value" (${idCol}, "ownerStoreId" ${fkCol}, "ownerSellerId" ${fkCol})`,
        );
        await queryRunner.query(
            `CREATE TABLE "asset" (${idCol}, "ownerStoreId" ${fkCol}, "ownerSellerId" ${fkCol})`,
        );
        await queryRunner.query(
            `CREATE TABLE "product_option_group" (${idCol}, "ownerStoreId" ${fkCol}, "ownerSellerId" ${fkCol})`,
        );
        await queryRunner.query(
            `CREATE TABLE "listing" (${idCol}, "productVariantId" ${fkCol} NOT NULL, "storeId" ${fkCol} NOT NULL, "sellerId" ${fkCol}, "status" varchar NOT NULL)`,
        );
        await queryRunner.query(
            `CREATE TABLE "product_store" ("productId" ${fkCol} NOT NULL, "storeId" ${fkCol} NOT NULL, "enabled" boolean NOT NULL, PRIMARY KEY ("productId", "storeId"))`,
        );
        await queryRunner.query(
            `CREATE TABLE "collection_store" ("collectionId" ${fkCol} NOT NULL, "storeId" ${fkCol} NOT NULL, PRIMARY KEY ("collectionId", "storeId"))`,
        );
        await queryRunner.query(
            `CREATE TABLE "customer_store" ("customerId" ${fkCol} NOT NULL, "storeId" ${fkCol} NOT NULL, PRIMARY KEY ("customerId", "storeId"))`,
        );
        await queryRunner.query(
            `CREATE TABLE "price_list" (${idCol}, "code" varchar NOT NULL, "name" varchar, "currencyCode" varchar NOT NULL,
             "isBase" boolean NOT NULL, "baseCurrencyCode" varchar, "priority" integer NOT NULL DEFAULT 0,
             "percentageAdjustment" integer, "ownerStoreId" ${fkCol}, "ownerSellerId" ${fkCol},
             UNIQUE ("ownerSellerId", "code"))`,
        );
        await queryRunner.query(
            `CREATE TABLE "price_list_entry" (${idCol}, "priceListId" ${fkCol} NOT NULL, "productVariantId" ${fkCol} NOT NULL,
             "minQuantity" integer NOT NULL DEFAULT 1, "price" integer NOT NULL)`,
        );
        await queryRunner.query(
            `CREATE TABLE "price_list_target" (${idCol}, "priceListId" ${fkCol} NOT NULL, "type" varchar NOT NULL)`,
        );
        await queryRunner.query(
            `CREATE TABLE "price_list_markets_market" ("priceListId" ${fkCol} NOT NULL, "marketId" ${fkCol} NOT NULL, PRIMARY KEY ("priceListId", "marketId"))`,
        );
        await queryRunner.query(
            `CREATE TABLE "role" (${idCol}, "code" varchar NOT NULL, "ownerStoreId" ${fkCol}, "ownerSellerId" ${fkCol})`,
        );
        await queryRunner.query(
            `CREATE TABLE "role_assignment" (${idCol}, "createdAt" datetime NOT NULL DEFAULT (datetime('now')),
             "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "userId" ${fkCol} NOT NULL,
             "roleId" ${fkCol} NOT NULL, "storeId" ${fkCol}, "sellerId" ${fkCol})`,
        );
        await queryRunner.query(`CREATE TABLE "api_key" (${idCol}, "userId" ${fkCol} NOT NULL)`);
        await queryRunner.query(
            `CREATE TABLE "stock_location" (${idCol}, "ownerStoreId" ${fkCol}, "ownerSellerId" ${fkCol})`,
        );
        await queryRunner.query(
            `CREATE TABLE "shipping_method" (${idCol}, "ownerStoreId" ${fkCol}, "ownerSellerId" ${fkCol})`,
        );
    }

    it('preserves varchar(36) column length on v4_seller_channel for UUID schemas and inserts missing Seller Listings', async () => {
        await createSellerConversionSchema({ uuidIds: true });
        await queryRunner.query(
            `INSERT INTO "channel" ("id", "code", "sellerId") VALUES
             ('ch-1', '__default_channel__', 'sel-1'),
             ('ch-2', 'bobs-parts', 'sel-2')`,
        );
        await queryRunner.query(
            `INSERT INTO "store" ("id", "code", "defaultMarketId", "defaultSalesChannelId") VALUES
             ('ch-1', '__default_channel__', 'mkt-1', 'sc-1'),
             ('ch-2', 'bobs-parts', 'mkt-2', 'sc-2')`,
        );
        await queryRunner.query(
            `INSERT INTO "market" ("id", "code", "storeId", "currencyCode") VALUES
             ('mkt-1', 'default', 'ch-1', 'USD'),
             ('mkt-2', 'bob', 'ch-2', 'USD')`,
        );
        await queryRunner.query(
            `INSERT INTO "sales_channel" ("id", "code", "storeId", "defaultMarketId", "assortment") VALUES
             ('sc-1', 'default', 'ch-1', 'mkt-1', 'ALL_EXCEPT'),
             ('sc-2', 'bob', 'ch-2', 'mkt-2', 'ALL_EXCEPT')`,
        );
        await queryRunner.query(
            `INSERT INTO "product" ("id", "ownerStoreId", "ownerSellerId") VALUES ('p-1', NULL, NULL)`,
        );
        await queryRunner.query(
            `INSERT INTO "product_variant" ("id", "productId", "deletedAt") VALUES ('pv-1', 'p-1', NULL)`,
        );
        // Variant is in both default Store and Bob's Channel, with NO existing shop listing row
        // (e.g. globalCatalog = 'ALL_EXCEPT' Store).
        await queryRunner.query(
            `INSERT INTO "product_variant_channels_channel" VALUES ('pv-1', 'ch-1'), ('pv-1', 'ch-2')`,
        );

        const result = await convertSellerChannels(queryRunner, [
            {
                code: 'bobs-parts',
                channelId: 'ch-2',
                sellerId: 'sel-2',
                kind: 'seller-and-store',
                detectedKind: 'seller-and-store',
                signals: null,
            },
        ]);

        const recordTable = await queryRunner.getTable(SELLER_CHANNEL_TABLE);
        expect(recordTable?.findColumnByName('channelId')?.length).toBe('36');
        expect(recordTable?.findColumnByName('sellerId')?.length).toBe('36');

        // Both the missing listing in ch-1 and the own-store listing in ch-2 were inserted
        const listings: Array<{ storeId: string; sellerId: string; status: string }> =
            await queryRunner.query(
                `SELECT "storeId", "sellerId", "status" FROM "listing" ORDER BY "storeId"`,
            );
        expect(listings).toEqual([
            { storeId: 'ch-1', sellerId: 'sel-2', status: 'LISTED' },
            { storeId: 'ch-2', sellerId: 'sel-2', status: 'LISTED' },
        ]);
        expect(result.sellerListings).toBe(2);
    });

    it('chunks copyPriceList() into batches of 500 variants and uses freeCode() in keepStorePrices() on code collision', async () => {
        await createSellerConversionSchema();
        await queryRunner.query(
            `INSERT INTO "channel" ("id", "code", "sellerId") VALUES
             (1, '__default_channel__', 1),
             (2, 'bobs-parts', 2)`,
        );
        await queryRunner.query(
            `INSERT INTO "store" ("id", "code", "defaultMarketId", "defaultSalesChannelId") VALUES
             (1, '__default_channel__', 1, 1),
             (2, 'bobs-parts', 2, 2)`,
        );
        await queryRunner.query(
            `INSERT INTO "market" ("id", "code", "storeId", "currencyCode") VALUES
             (1, 'default', 1, 'USD'),
             (2, 'bob', 2, 'USD')`,
        );
        await queryRunner.query(
            `INSERT INTO "sales_channel" ("id", "code", "storeId", "defaultMarketId", "assortment") VALUES
             (1, 'default', 1, 1, 'ALL_EXCEPT'),
             (2, 'bob', 2, 2, 'ALL_EXCEPT')`,
        );
        await queryRunner.query(`INSERT INTO "product" ("id", "ownerStoreId") VALUES (1, 2)`);

        // Create 1100 variants so copyPriceList() must chunk IN (:...variantIds) on SQLite (limit 999)
        const total = 1100;
        const variantVals: string[] = [];
        const pvccVals: string[] = [];
        const storeEntries: string[] = [];
        const bobEntries: string[] = [];
        for (let i = 1; i <= total; i++) {
            variantVals.push(`(${i}, 1, NULL)`);
            pvccVals.push(`(${i}, 1)`, `(${i}, 2)`);
            storeEntries.push(`(1, ${i}, 1, 2000)`);
            bobEntries.push(`(2, ${i}, 1, 1500)`);
        }
        await queryRunner.query(
            `INSERT INTO "product_variant" ("id", "productId", "deletedAt") VALUES ${variantVals.join(', ')}`,
        );
        await queryRunner.query(
            `INSERT INTO "product_variant_channels_channel" VALUES ${pvccVals.join(', ')}`,
        );

        // PriceList 1 = default Store's base USD list (price 2000)
        // PriceList 2 = Bob's base USD list (price 1500)
        // PriceList 3 = an existing Seller-owned PriceList whose code collides with '__default_channel__-usd'
        await queryRunner.query(
            `INSERT INTO "price_list" ("id", "code", "name", "currencyCode", "isBase", "ownerStoreId", "ownerSellerId") VALUES
             (1, 'base-usd', 'Default USD', 'USD', 1, 1, NULL),
             (2, 'base-usd', 'Bob USD', 'USD', 1, 2, NULL),
             (3, '__default_channel__-usd', 'Existing colliding list', 'USD', 0, NULL, 2)`,
        );
        await queryRunner.query(
            `INSERT INTO "price_list_target" ("priceListId", "type") VALUES (1, 'public'), (2, 'public')`,
        );
        await queryRunner.query(
            `INSERT INTO "price_list_entry" ("priceListId", "productVariantId", "minQuantity", "price") VALUES ${storeEntries.join(', ')}`,
        );
        await queryRunner.query(
            `INSERT INTO "price_list_entry" ("priceListId", "productVariantId", "minQuantity", "price") VALUES ${bobEntries.join(', ')}`,
        );

        const entryInsertBatchSizes: number[] = [];
        const origQuery = queryRunner.query.bind(queryRunner);
        vi.spyOn(queryRunner, 'query').mockImplementation(((
            statement: string,
            params?: any[],
            structured?: boolean,
        ) => {
            if (/INSERT INTO "price_list_entry"[\s\S]*e\."productVariantId" IN/i.test(statement)) {
                const inClause = /IN \(([^)]+)\)/i.exec(statement)?.[1];
                entryInsertBatchSizes.push(inClause ? inClause.split(',').length : 0);
            }
            return origQuery(statement, params, structured as any);
        }) as typeof queryRunner.query);

        const result = await convertSellerChannels(queryRunner, [
            {
                code: 'bobs-parts',
                channelId: 2,
                sellerId: 2,
                kind: 'seller-and-store',
                detectedKind: 'seller-and-store',
                signals: null,
            },
        ]);

        expect(result.storePriceLists).toBe(1);
        expect(entryInsertBatchSizes).toEqual([500, 500, 100]);
        const sellerLists: Array<{ id: number; code: string }> = await queryRunner.query(
            `SELECT "id", "code" FROM "price_list" WHERE "ownerSellerId" = 2 ORDER BY "code"`,
        );
        expect(sellerLists.map(l => l.code)).toEqual([
            '__default_channel__-usd',
            '__default_channel__-usd-2',
            'base-usd',
        ]);
        const copiedList = sellerLists.find(l => l.code === '__default_channel__-usd-2');
        expect(copiedList).toBeDefined();
        const [{ count }] = await queryRunner.query(
            `SELECT COUNT(*) AS "count" FROM "price_list_entry" WHERE "priceListId" = ${String(copiedList?.id)}`,
        );
        expect(Number(count)).toBe(total);
    });

    it('does not insert Seller Listings in another pure Seller Channel Store when two pure Sellers share a variant', async () => {
        const fullDs = await initializeDataSource({
            type: 'better-sqlite3',
            database: ':memory:',
            entities,
            synchronize: true,
        });
        const qr = fullDs.createQueryRunner();
        try {
            await qr.query(`PRAGMA foreign_keys = OFF`);
            await qr.query(`INSERT INTO "customer_pool" ("id", "code") VALUES (1, 'default')`);
            await qr.query(
                `INSERT INTO "seller" ("id", "name") VALUES (1, 'Default'), (2, 'Seller A'), (3, 'Seller B')`,
            );
            // The v3 channel table: no entity maps it any more
            await qr.query(
                `CREATE TABLE "channel" ("id" integer PRIMARY KEY NOT NULL, "code" varchar NOT NULL,
                 "token" varchar NOT NULL, "defaultLanguageCode" varchar NOT NULL,
                 "defaultCurrencyCode" varchar NOT NULL, "pricesIncludeTax" boolean NOT NULL,
                 "sellerId" integer)`,
            );
            await qr.query(
                `INSERT INTO "channel" ("id", "code", "token", "defaultLanguageCode", "defaultCurrencyCode",
                 "pricesIncludeTax", "sellerId") VALUES
                 (1, '__default_channel__', 't-default', 'en', 'USD', 0, 1),
                 (2, 'seller-a', 't-a', 'en', 'USD', 0, 2),
                 (3, 'seller-b', 't-b', 'en', 'USD', 0, 3)`,
            );
            await qr.query(
                `INSERT INTO "store" ("id", "code", "defaultLanguageCode", "poolId", "globalCatalog") VALUES
                 (1, '__default_channel__', 'en', 1, 'ALL_EXCEPT'),
                 (2, 'seller-a', 'en', 1, 'ONLY'),
                 (3, 'seller-b', 'en', 1, 'ONLY')`,
            );
            await qr.query(
                `INSERT INTO "market" ("id", "code", "storeId", "currencyCode", "defaultLanguageCode",
                 "pricesIncludeTax") VALUES
                 (1, 'default', 1, 'USD', 'en', 0),
                 (2, 'a', 2, 'USD', 'en', 0),
                 (3, 'b', 3, 'USD', 'en', 0)`,
            );
            await qr.query(
                `INSERT INTO "sales_channel" ("id", "code", "token", "storeId", "defaultMarketId",
                 "assortment") VALUES
                 (1, 'default', 't-default', 1, 1, 'ALL_EXCEPT'),
                 (2, 'a', 't-a', 2, 2, 'ALL_EXCEPT'),
                 (3, 'b', 't-b', 3, 3, 'ALL_EXCEPT')`,
            );
            await qr.query(`INSERT INTO "product" ("id", "enabled") VALUES (1, 1)`);
            await qr.query(
                `INSERT INTO "product_variant" ("id", "productId", "enabled", "sku",
                 "outOfStockThreshold", "useGlobalOutOfStockThreshold", "trackInventory")
                 VALUES (10, 1, 1, 'SHARED', 0, 1, 'INHERIT')`,
            );
            // Shared variant in default Store (1) and both pure Seller Channels (2 and 3)
            await qr.query(
                `CREATE TABLE IF NOT EXISTS "product_variant_channels_channel" (
                 "productVariantId" integer NOT NULL, "channelId" integer NOT NULL,
                 PRIMARY KEY ("productVariantId", "channelId"))`,
            );
            await qr.query(`INSERT INTO "product_variant_channels_channel" VALUES (10, 1), (10, 2), (10, 3)`);

            const result = await convertSellerChannels(qr, [
                {
                    code: 'seller-a',
                    channelId: 2,
                    sellerId: 2,
                    kind: 'seller',
                    detectedKind: 'store',
                    signals: null,
                },
                {
                    code: 'seller-b',
                    channelId: 3,
                    sellerId: 3,
                    kind: 'seller',
                    detectedKind: 'store',
                    signals: null,
                },
            ]);

            // Only listings in the storefront Store (1) were written — neither Seller got a listing in
            // the other pure Seller's Store.
            const listings: Array<{ storeId: number; sellerId: number; status: string }> = await qr.query(
                `SELECT "storeId", "sellerId", "status" FROM "listing" ORDER BY "sellerId", "storeId"`,
            );
            expect(listings).toEqual([
                { storeId: 1, sellerId: 2, status: 'LISTED' },
                { storeId: 1, sellerId: 3, status: 'LISTED' },
            ]);
            expect(result.sellerListings).toBe(2);
        } finally {
            await qr.release();
            await fullDs.destroy();
        }
    });
});
