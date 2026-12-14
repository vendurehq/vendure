import { DataSource, QueryRunner } from 'typeorm';
import { describe, expect, it } from 'vitest';

import {
    buildChannelsMigrationReport,
    groupPairs,
    predictMethodCopies,
    predictSharedStockLocations,
    ReportChannel,
} from './v4_0_channels_report';
import { SellerChannelClassification } from './v4_0_seller_channels';
import { chooseStockLocationOwner } from './v4_0_stock_location_owners';

const channel = (code: string, id = code) => ({ id, code });

describe('groupPairs()', () => {
    it('joins the pairs which share a Channel into one group, with the signals of each pair', () => {
        const [de, at, ch, web, app] = ['de', 'at', 'ch', 'web', 'app'].map(code => channel(code));
        expect(
            groupPairs([
                [de, at, 'de-at'],
                [web, app, 'web-app'],
                [ch, de, 'ch-de'],
            ]),
        ).toEqual([
            { codes: ['app', 'web'], signals: ['web-app'] },
            { codes: ['at', 'ch', 'de'], signals: ['ch-de', 'de-at'] },
        ]);
    });

    it('merges two groups which a later pair connects, with deterministic signal order', () => {
        const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(code => channel(code));
        const pairs: Array<[{ code: string }, { code: string }, string]> = [
            [a, b, 'a-b'],
            [c, d, 'c-d'],
            [b, c, 'b-c'],
        ];
        expect(groupPairs(pairs)).toEqual([{ codes: ['a', 'b', 'c', 'd'], signals: ['a-b', 'b-c', 'c-d'] }]);
        expect(groupPairs([...pairs].reverse())).toEqual(groupPairs(pairs));
    });

    it('returns no group for no pairs', () => {
        expect(groupPairs([])).toEqual([]);
    });
});

describe('chooseStockLocationOwner()', () => {
    const defaultChannel = channel('__default_channel__', '1');
    const de = channel('de', '2');
    const at = channel('at', '3');

    it('gives a location of one other Channel to that Channel', () => {
        expect(chooseStockLocationOwner([defaultChannel, de], defaultChannel)).toEqual({
            owner: de,
            shared: false,
        });
        expect(chooseStockLocationOwner([de, defaultChannel], defaultChannel)).toEqual({
            owner: de,
            shared: false,
        });
    });

    it('gives a shared location to the default Channel when it had it', () => {
        expect(chooseStockLocationOwner([defaultChannel, de, at], defaultChannel)).toEqual({
            owner: defaultChannel,
            shared: true,
        });
    });

    it('gives a shared location to the oldest Channel when the default Channel did not have it', () => {
        expect(chooseStockLocationOwner([at, de], defaultChannel)).toEqual({ owner: at, shared: true });
    });

    it('gives a location of no Channel to the default Channel', () => {
        expect(chooseStockLocationOwner([], defaultChannel)).toEqual({
            owner: defaultChannel,
            shared: false,
        });
    });
});

describe('the predictions of the Seller Channels', () => {
    const reportChannel = (code: string, id: string, createdAt: number): ReportChannel => ({
        id,
        code,
        createdAt,
        currencies: ['USD'],
        languages: ['en'],
        taxZoneId: null,
        pool: 'default',
    });
    const defaultChannel = reportChannel('__default_channel__', '1', 0);
    const seller = reportChannel('bobs-parts', '2', 1);
    const store = reportChannel('alices-wares', '3', 2);
    const sellerIds = new Set([seller.id]);

    it('counts a Seller Channel in a shared location, which the default Channel keeps', () => {
        expect(
            predictSharedStockLocations(
                new Map([['7', [defaultChannel, seller, store]]]),
                new Map([['7', 'Shared Warehouse']]),
                defaultChannel,
                sellerIds,
            ),
        ).toEqual([
            {
                id: '7',
                name: 'Shared Warehouse',
                ownerChannelCode: '__default_channel__',
                channelCodes: ['__default_channel__', 'alices-wares', 'bobs-parts'],
            },
        ]);
    });

    it('names the Seller as the owner of a shared location whose oldest Channel is a Seller Channel', () => {
        expect(
            predictSharedStockLocations(
                new Map([['7', [seller, store]]]),
                new Map(),
                defaultChannel,
                sellerIds,
            ),
        ).toEqual([
            {
                id: '7',
                name: '7',
                ownerChannelCode: 'Seller of bobs-parts',
                channelCodes: ['alices-wares', 'bobs-parts'],
            },
        ]);
    });

    it("lists the copy of a ShippingMethod for a Seller Channel as the Seller's", () => {
        expect(
            predictMethodCopies(
                'ShippingMethod',
                new Map([['4', [seller, store]]]),
                new Map([['4', 'standard']]),
                defaultChannel,
                sellerIds,
            ),
        ).toEqual([
            {
                entity: 'ShippingMethod',
                id: '4',
                name: 'standard',
                ownerChannelCode: 'Seller of bobs-parts',
                copyChannelCodes: ['alices-wares'],
            },
        ]);
    });

    it('lists the copy of a PaymentMethod for a Seller Channel by the Channel code', () => {
        expect(
            predictMethodCopies(
                'PaymentMethod',
                new Map([['1', [defaultChannel, seller]]]),
                new Map([['1', 'card']]),
                defaultChannel,
                sellerIds,
            ),
        ).toEqual([
            {
                entity: 'PaymentMethod',
                id: '1',
                name: 'card',
                ownerChannelCode: '__default_channel__',
                copyChannelCodes: ['bobs-parts'],
            },
        ]);
    });

    it('produces identical location and method predictions when channels arrive in reverse order', () => {
        const locationForward = predictSharedStockLocations(
            new Map([
                ['1', [seller, store]],
                ['2', [defaultChannel, seller, store]],
            ]),
            new Map([
                ['1', 'Warehouse B'],
                ['2', 'Warehouse A'],
            ]),
            defaultChannel,
            sellerIds,
        );
        const locationReverse = predictSharedStockLocations(
            new Map([
                ['2', [store, seller, defaultChannel]],
                ['1', [store, seller]],
            ]),
            new Map([
                ['2', 'Warehouse A'],
                ['1', 'Warehouse B'],
            ]),
            defaultChannel,
            sellerIds,
        );
        expect(locationReverse).toEqual(locationForward);

        const methodForward = predictMethodCopies(
            'ShippingMethod',
            new Map([
                ['1', [seller, store]],
                ['2', [defaultChannel, seller, store]],
            ]),
            new Map([
                ['1', 'z-shipping'],
                ['2', 'a-shipping'],
            ]),
            defaultChannel,
            sellerIds,
        );
        const methodReverse = predictMethodCopies(
            'ShippingMethod',
            new Map([
                ['2', [store, seller, defaultChannel]],
                ['1', [store, seller]],
            ]),
            new Map([
                ['2', 'a-shipping'],
                ['1', 'z-shipping'],
            ]),
            defaultChannel,
            sellerIds,
        );
        expect(methodReverse).toEqual(methodForward);
    });
});

describe('buildChannelsMigrationReport() cross-DB determinism', () => {
    interface SeedChannel {
        code: string;
        defaultCurrencyCode: string;
        availableCurrencyCodes: string;
        defaultLanguageCode: string;
        availableLanguageCodes: string;
        defaultTaxZoneId: number;
        pool: string;
    }

    const seedChannels: SeedChannel[] = [
        {
            code: '_tenant',
            defaultCurrencyCode: 'USD',
            availableCurrencyCodes: 'USD',
            defaultLanguageCode: 'en',
            availableLanguageCodes: 'en',
            defaultTaxZoneId: 1,
            pool: '_tenant',
        },
        {
            code: 'acme',
            defaultCurrencyCode: 'USD',
            availableCurrencyCodes: 'USD',
            defaultLanguageCode: 'en',
            availableLanguageCodes: 'en',
            defaultTaxZoneId: 1,
            pool: 'acme',
        },
        {
            code: 'alices-wares',
            defaultCurrencyCode: 'USD',
            availableCurrencyCodes: 'USD',
            defaultLanguageCode: 'en',
            availableLanguageCodes: 'en',
            defaultTaxZoneId: 1,
            pool: 'default',
        },
        {
            code: 'app',
            defaultCurrencyCode: 'USD',
            availableCurrencyCodes: 'USD',
            defaultLanguageCode: 'en',
            availableLanguageCodes: 'en',
            defaultTaxZoneId: 1,
            pool: 'default',
        },
        {
            code: 'at',
            defaultCurrencyCode: 'EUR',
            availableCurrencyCodes: 'EUR',
            defaultLanguageCode: 'de',
            availableLanguageCodes: 'de',
            defaultTaxZoneId: 1,
            pool: 'default',
        },
        {
            code: 'bobs-parts',
            defaultCurrencyCode: 'USD',
            availableCurrencyCodes: 'USD',
            defaultLanguageCode: 'en',
            availableLanguageCodes: 'en',
            defaultTaxZoneId: 1,
            pool: 'default',
        },
        {
            code: 'ch',
            defaultCurrencyCode: 'CHF',
            availableCurrencyCodes: 'CHF,EUR',
            defaultLanguageCode: 'de',
            availableLanguageCodes: 'de',
            defaultTaxZoneId: 2,
            pool: 'default',
        },
        {
            code: 'de',
            defaultCurrencyCode: 'EUR',
            availableCurrencyCodes: 'EUR',
            defaultLanguageCode: 'de',
            availableLanguageCodes: 'de',
            defaultTaxZoneId: 3,
            pool: 'default',
        },
        {
            code: 'education',
            defaultCurrencyCode: 'USD',
            availableCurrencyCodes: 'USD',
            defaultLanguageCode: 'en',
            availableLanguageCodes: 'en',
            defaultTaxZoneId: 1,
            pool: 'default',
        },
        {
            code: 'globex',
            defaultCurrencyCode: 'USD',
            availableCurrencyCodes: 'USD',
            defaultLanguageCode: 'en',
            availableLanguageCodes: 'en',
            defaultTaxZoneId: 1,
            pool: 'globex',
        },
        {
            code: 'trade',
            defaultCurrencyCode: 'USD',
            availableCurrencyCodes: 'USD',
            defaultLanguageCode: 'en',
            availableLanguageCodes: 'en',
            defaultTaxZoneId: 1,
            pool: 'default',
        },
        {
            code: 'web',
            defaultCurrencyCode: 'USD',
            availableCurrencyCodes: 'USD',
            defaultLanguageCode: 'en',
            availableLanguageCodes: 'en',
            defaultTaxZoneId: 1,
            pool: 'default',
        },
        {
            code: 'wholesale',
            defaultCurrencyCode: 'USD',
            availableCurrencyCodes: 'USD',
            defaultLanguageCode: 'en',
            availableLanguageCodes: 'en',
            defaultTaxZoneId: 1,
            pool: 'default',
        },
    ];

    async function runReportWithOrder(reverse: boolean) {
        const dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
        await dataSource.initialize();
        const queryRunner = dataSource.createQueryRunner();
        try {
            for (const ddl of [
                `CREATE TABLE "channel" (
                    "id" integer PRIMARY KEY AUTOINCREMENT,
                    "code" varchar NOT NULL,
                    "createdAt" varchar NOT NULL,
                    "defaultCurrencyCode" varchar NOT NULL,
                    "availableCurrencyCodes" text,
                    "defaultLanguageCode" varchar NOT NULL,
                    "availableLanguageCodes" text,
                    "defaultTaxZoneId" integer
                )`,
                `CREATE TABLE "product" ("id" integer PRIMARY KEY, "deletedAt" datetime)`,
                `CREATE TABLE "product_translation" (
                    "id" integer PRIMARY KEY AUTOINCREMENT,
                    "baseId" integer NOT NULL,
                    "languageCode" varchar NOT NULL,
                    "slug" varchar
                )`,
                `CREATE TABLE "product_channels_channel" ("productId" integer NOT NULL, "channelId" integer NOT NULL)`,
                `CREATE TABLE "collection" ("id" integer PRIMARY KEY)`,
                `CREATE TABLE "collection_translation" (
                    "id" integer PRIMARY KEY AUTOINCREMENT,
                    "baseId" integer NOT NULL,
                    "languageCode" varchar NOT NULL,
                    "slug" varchar
                )`,
                `CREATE TABLE "collection_channels_channel" ("collectionId" integer NOT NULL, "channelId" integer NOT NULL)`,
                `CREATE TABLE "product_variant" (
                    "id" integer PRIMARY KEY,
                    "productId" integer NOT NULL,
                    "sku" varchar NOT NULL,
                    "deletedAt" datetime
                )`,
                `CREATE TABLE "product_variant_price" (
                    "id" integer PRIMARY KEY AUTOINCREMENT,
                    "variantId" integer NOT NULL,
                    "channelId" integer NOT NULL,
                    "currencyCode" varchar NOT NULL,
                    "price" integer NOT NULL
                )`,
                `CREATE TABLE "promotion" ("id" integer PRIMARY KEY, "deletedAt" datetime)`,
                `CREATE TABLE "promotion_translation" (
                    "id" integer PRIMARY KEY AUTOINCREMENT,
                    "baseId" integer NOT NULL,
                    "name" varchar
                )`,
                `CREATE TABLE "promotion_channels_channel" ("promotionId" integer NOT NULL, "channelId" integer NOT NULL)`,
                `CREATE TABLE "customer" ("id" integer PRIMARY KEY, "deletedAt" datetime, "userId" integer)`,
                `CREATE TABLE "customer_channels_channel" ("customerId" integer NOT NULL, "channelId" integer NOT NULL)`,
                `CREATE TABLE "administrator" ("id" integer PRIMARY KEY, "deletedAt" datetime, "userId" integer)`,
                `CREATE TABLE "user" ("id" integer PRIMARY KEY, "identifier" varchar NOT NULL, "deletedAt" datetime)`,
                `CREATE TABLE "role" ("id" integer PRIMARY KEY, "code" varchar NOT NULL, "permissions" text NOT NULL)`,
                `CREATE TABLE "user_roles_role" ("userId" integer NOT NULL, "roleId" integer NOT NULL)`,
                `CREATE TABLE "role_channels_channel" ("roleId" integer NOT NULL, "channelId" integer NOT NULL)`,
                `CREATE TABLE "api_key" ("id" integer PRIMARY KEY, "userId" integer NOT NULL)`,
                `CREATE TABLE "api_key_translation" (
                    "id" integer PRIMARY KEY AUTOINCREMENT,
                    "baseId" integer NOT NULL,
                    "name" varchar
                )`,
                `CREATE TABLE "stock_location" ("id" integer PRIMARY KEY, "name" varchar NOT NULL)`,
                `CREATE TABLE "stock_location_channels_channel" ("stockLocationId" integer NOT NULL, "channelId" integer NOT NULL)`,
                `CREATE TABLE "shipping_method" ("id" integer PRIMARY KEY, "code" varchar NOT NULL, "deletedAt" datetime)`,
                `CREATE TABLE "shipping_method_channels_channel" ("shippingMethodId" integer NOT NULL, "channelId" integer NOT NULL)`,
                `CREATE TABLE "payment_method" ("id" integer PRIMARY KEY, "code" varchar NOT NULL)`,
                `CREATE TABLE "payment_method_channels_channel" ("paymentMethodId" integer NOT NULL, "channelId" integer NOT NULL)`,
                `CREATE TABLE "pool_thing_channels" ("poolThingId" integer NOT NULL, "channelId" integer NOT NULL)`,
            ]) {
                await queryRunner.query(ddl);
            }

            const maybeReverse = <T>(items: T[]): T[] => (reverse ? [...items].reverse() : [...items]);

            await queryRunner.query(
                `INSERT INTO "channel" (
                    "code", "createdAt", "defaultCurrencyCode", "availableCurrencyCodes",
                    "defaultLanguageCode", "availableLanguageCodes", "defaultTaxZoneId"
                ) VALUES ('__default_channel__', '2026-01-01T00:00:00.000Z', 'USD', 'USD', 'en', 'en', 1)`,
            );
            const orderedChannels = maybeReverse(seedChannels);
            for (const [index, ch] of orderedChannels.entries()) {
                // Distinct millisecond timestamps in insertion order, reproducing Postgres/MySQL/MariaDB
                const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, 1, index + 1)).toISOString();
                await queryRunner.query(
                    `INSERT INTO "channel" (
                        "code", "createdAt", "defaultCurrencyCode", "availableCurrencyCodes",
                        "defaultLanguageCode", "availableLanguageCodes", "defaultTaxZoneId"
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                    [
                        ch.code,
                        createdAt,
                        ch.defaultCurrencyCode,
                        ch.availableCurrencyCodes,
                        ch.defaultLanguageCode,
                        ch.availableLanguageCodes,
                        ch.defaultTaxZoneId,
                    ],
                );
            }

            const channelRows: Array<{ id: number; code: string }> = await queryRunner.query(
                `SELECT "id", "code" FROM "channel"`,
            );
            const idOf = (code: string) => {
                const found = channelRows.find(r => r.code === code);
                if (!found) {
                    throw new Error(`Missing channel ${code}`);
                }
                return found.id;
            };
            const poolByCode = new Map<string, string>([
                ['__default_channel__', 'default'],
                ...seedChannels.map(c => [c.code, c.pool] as const),
            ]);

            // Products 1 & 2 (default catalog + B2B + regions), 3 & 4 (touchpoints), 5 & 6 (duplicate SKU/slug in acme)
            for (const id of maybeReverse([1, 2, 3, 4, 5, 6])) {
                await queryRunner.query(`INSERT INTO "product" ("id", "deletedAt") VALUES (?, NULL)`, [id]);
            }
            for (const [baseId, slug] of maybeReverse<readonly [number, string]>([
                [1, 'mug'],
                [2, 'mug'],
                [3, 'touch-a'],
                [4, 'touch-b'],
                [5, 'regional-item'],
                [6, 'regional-item'],
            ])) {
                await queryRunner.query(
                    `INSERT INTO "product_translation" ("baseId", "languageCode", "slug") VALUES (?, 'en', ?)`,
                    [baseId, slug],
                );
            }
            for (const [productId, code] of maybeReverse<readonly [number, string]>([
                [1, '__default_channel__'],
                [2, '__default_channel__'],
                [1, 'at'],
                [2, 'at'],
                [1, 'ch'],
                [1, 'de'],
                [2, 'de'],
                [3, 'app'],
                [4, 'app'],
                [3, 'web'],
                [4, 'web'],
                [1, 'education'],
                [2, 'education'],
                [1, 'wholesale'],
                [2, 'wholesale'],
                [1, 'trade'],
                [5, 'acme'],
                [6, 'acme'],
            ])) {
                await queryRunner.query(
                    `INSERT INTO "product_channels_channel" ("productId", "channelId") VALUES (?, ?)`,
                    [productId, idOf(code)],
                );
            }

            // Variants (ids 2 and 10 share SKU 'DUP-GLOBAL' to exercise numeric id sorting)
            for (const [id, productId, sku] of maybeReverse<readonly [number, number, string]>([
                [2, 1, 'DUP-GLOBAL'],
                [10, 2, 'DUP-GLOBAL'],
                [3, 3, 'TOUCH-A'],
                [4, 4, 'TOUCH-B'],
                [5, 5, 'DUP-ACME'],
                [6, 6, 'DUP-ACME'],
            ])) {
                await queryRunner.query(
                    `INSERT INTO "product_variant" ("id", "productId", "sku", "deletedAt") VALUES (?, ?, ?, NULL)`,
                    [id, productId, sku],
                );
            }

            for (const [variantId, code, currency, price] of maybeReverse<
                readonly [number, string, string, number]
            >([
                [2, '__default_channel__', 'USD', 1000],
                [10, '__default_channel__', 'USD', 2000],
                [2, 'education', 'USD', 900],
                [10, 'education', 'USD', 1800],
                [2, 'wholesale', 'USD', 800],
                [10, 'wholesale', 'USD', 1600],
                [2, 'trade', 'USD', 850],
                [3, 'app', 'USD', 1500],
                [4, 'app', 'USD', 2500],
                [3, 'web', 'USD', 1500],
                [4, 'web', 'USD', 2500],
            ])) {
                await queryRunner.query(
                    `INSERT INTO "product_variant_price" ("variantId", "channelId", "currencyCode", "price") VALUES (?, ?, ?, ?)`,
                    [variantId, idOf(code), currency, price],
                );
            }

            // Promotions
            for (const id of maybeReverse([1, 2])) {
                await queryRunner.query(`INSERT INTO "promotion" ("id", "deletedAt") VALUES (?, NULL)`, [id]);
            }
            for (const [baseId, name] of maybeReverse<readonly [number, string]>([
                [1, 'welcome'],
                [1, 'willkommen'],
                [2, 'bulk'],
            ])) {
                await queryRunner.query(
                    `INSERT INTO "promotion_translation" ("baseId", "name") VALUES (?, ?)`,
                    [baseId, name],
                );
            }
            for (const [promotionId, code] of maybeReverse<readonly [number, string]>([
                [1, '__default_channel__'],
                [1, 'at'],
                [1, 'ch'],
                [1, 'de'],
                [2, '__default_channel__'],
                [2, 'wholesale'],
            ])) {
                await queryRunner.query(
                    `INSERT INTO "promotion_channels_channel" ("promotionId", "channelId") VALUES (?, ?)`,
                    [promotionId, idOf(code)],
                );
            }

            // Customers for B2B segments
            for (const id of maybeReverse([1, 2, 3])) {
                await queryRunner.query(
                    `INSERT INTO "customer" ("id", "deletedAt", "userId") VALUES (?, NULL, NULL)`,
                    [id],
                );
            }
            for (const [customerId, code] of maybeReverse<readonly [number, string]>([
                [1, 'education'],
                [2, 'wholesale'],
                [3, 'trade'],
            ])) {
                await queryRunner.query(
                    `INSERT INTO "customer_channels_channel" ("customerId", "channelId") VALUES (?, ?)`,
                    [customerId, idOf(code)],
                );
            }

            // Users, roles, API key
            for (const [id, identifier] of maybeReverse<readonly [number, string]>([
                [1, 'superadmin'],
                [2, 'orders@example.com'],
                [3, 'z-generated-api-key-user'],
                [4, 'alpha@example.com'],
            ])) {
                await queryRunner.query(
                    `INSERT INTO "user" ("id", "identifier", "deletedAt") VALUES (?, ?, NULL)`,
                    [id, identifier],
                );
                await queryRunner.query(
                    `INSERT INTO "administrator" ("id", "deletedAt", "userId") VALUES (?, NULL, ?)`,
                    [id, id],
                );
            }
            for (const [id, code, permissions] of maybeReverse<readonly [number, string, string]>([
                [1, '__customer_role__', 'Authenticated'],
                [2, 'orders', 'ReadOrder,UpdateOrder'],
                [3, 'integration', 'ReadCatalog,ReadOrder'],
                [4, 'bobs-parts-admin', 'UpdateCountry,ReadCountry'],
                [5, 'alices-wares-admin', 'UpdateCountry,ReadCountry'],
            ])) {
                await queryRunner.query(`INSERT INTO "role" ("id", "code", "permissions") VALUES (?, ?, ?)`, [
                    id,
                    code,
                    permissions,
                ]);
            }
            for (const [userId, roleId] of maybeReverse<readonly [number, number]>([
                [2, 2],
                [3, 3],
                [4, 2],
                [4, 3],
            ])) {
                await queryRunner.query(`INSERT INTO "user_roles_role" ("userId", "roleId") VALUES (?, ?)`, [
                    userId,
                    roleId,
                ]);
            }
            for (const [roleId, code] of maybeReverse<readonly [number, string]>([
                [2, '__default_channel__'],
                [3, '__default_channel__'],
                [4, 'bobs-parts'],
                [5, 'alices-wares'],
            ])) {
                await queryRunner.query(
                    `INSERT INTO "role_channels_channel" ("roleId", "channelId") VALUES (?, ?)`,
                    [roleId, idOf(code)],
                );
            }
            await queryRunner.query(`INSERT INTO "api_key" ("id", "userId") VALUES (1, 3)`);
            for (const name of maybeReverse(['integration', 'z-integration'])) {
                await queryRunner.query(
                    `INSERT INTO "api_key_translation" ("baseId", "name") VALUES (1, ?)`,
                    [name],
                );
            }

            // Shared stock locations
            for (const [id, name] of maybeReverse<readonly [number, string]>([
                [1, 'Shared Warehouse'],
                [2, 'EU Warehouse'],
            ])) {
                await queryRunner.query(`INSERT INTO "stock_location" ("id", "name") VALUES (?, ?)`, [
                    id,
                    name,
                ]);
            }
            for (const [locationId, code] of maybeReverse<readonly [number, string]>([
                [1, '__default_channel__'],
                [1, 'app'],
                [1, 'web'],
                [2, '__default_channel__'],
                [2, 'at'],
                [2, 'de'],
            ])) {
                await queryRunner.query(
                    `INSERT INTO "stock_location_channels_channel" ("stockLocationId", "channelId") VALUES (?, ?)`,
                    [locationId, idOf(code)],
                );
            }

            // Shipping & payment methods
            for (const [id, code] of maybeReverse<readonly [number, string]>([
                [4, 'bobs-parts-shipping'],
                [5, 'alices-wares-shipping'],
            ])) {
                await queryRunner.query(
                    `INSERT INTO "shipping_method" ("id", "code", "deletedAt") VALUES (?, ?, NULL)`,
                    [id, code],
                );
            }
            for (const [methodId, code] of maybeReverse<readonly [number, string]>([
                [4, '__default_channel__'],
                [4, 'bobs-parts'],
                [5, '__default_channel__'],
                [5, 'alices-wares'],
            ])) {
                await queryRunner.query(
                    `INSERT INTO "shipping_method_channels_channel" ("shippingMethodId", "channelId") VALUES (?, ?)`,
                    [methodId, idOf(code)],
                );
            }
            for (const [id, code] of maybeReverse<readonly [number, string]>([
                [1, 'web-payment'],
                [2, 'app-payment'],
            ])) {
                await queryRunner.query(`INSERT INTO "payment_method" ("id", "code") VALUES (?, ?)`, [
                    id,
                    code,
                ]);
            }
            for (const [methodId, code] of maybeReverse<readonly [number, string]>([
                [1, '__default_channel__'],
                [1, 'web'],
                [2, '__default_channel__'],
                [2, 'app'],
            ])) {
                await queryRunner.query(
                    `INSERT INTO "payment_method_channels_channel" ("paymentMethodId", "channelId") VALUES (?, ?)`,
                    [methodId, idOf(code)],
                );
            }

            // PoolScoped plugin join rows (ids 2 and 10 to test numeric id sort)
            for (const [poolThingId, code] of maybeReverse<readonly [number, string]>([
                [2, '_tenant'],
                [2, 'acme'],
                [2, 'globex'],
                [10, 'acme'],
                [10, 'globex'],
            ])) {
                await queryRunner.query(
                    `INSERT INTO "pool_thing_channels" ("poolThingId", "channelId") VALUES (?, ?)`,
                    [poolThingId, idOf(code)],
                );
            }

            const sellerChannels: SellerChannelClassification[] = maybeReverse([
                {
                    code: 'alices-wares',
                    channelId: idOf('alices-wares'),
                    sellerId: 3,
                    kind: 'seller-and-store',
                    detectedKind: 'seller-and-store',
                    signals: null,
                },
                {
                    code: 'bobs-parts',
                    channelId: idOf('bobs-parts'),
                    sellerId: 2,
                    kind: 'seller',
                    detectedKind: 'seller',
                    signals: null,
                },
            ]);

            (queryRunner.manager as any).getRepository = () => ({
                find: () => Promise.resolve(maybeReverse(channelRows.map(r => ({ id: r.id, code: r.code })))),
            });

            if (reverse) {
                const rawQuery = queryRunner.query.bind(queryRunner);
                queryRunner.query = (async (
                    query: string,
                    parameters?: any[],
                    useStructuredResult?: boolean,
                ) => {
                    const res = await rawQuery(query, parameters, useStructuredResult as any);
                    return Array.isArray(res) ? [...res].reverse() : res;
                }) as QueryRunner['query'];
            }

            return await buildChannelsMigrationReport(
                queryRunner,
                {
                    poolForChannel: ({ code }) => poolByCode.get(code) ?? 'default',
                    entities: {
                        TestPoolThing: { shape: 'PoolScoped', channelJoinTable: 'pool_thing_channels' },
                    },
                },
                { sellerChannels },
            );
        } finally {
            await queryRunner.release();
            await dataSource.destroy();
        }
    }

    it('returns identical patterns, signals, and review items when channels and query rows are reversed', async () => {
        const forward = await runReportWithOrder(false);
        const reverse = await runReportWithOrder(true);

        expect(reverse).toEqual(forward);
        expect(forward.patterns.map(p => [p.kind, p.channelCodes])).toEqual([
            ['tenants', ['_tenant', 'acme', 'globex']],
            ['touchpoints', ['app', 'web']],
            ['regions', ['at', 'ch', 'de']],
            ['b2bSegments', ['education', 'wholesale']],
            ['b2bSegmentsWithOtherProducts', ['trade']],
            ['marketplace', ['alices-wares', 'bobs-parts']],
        ]);
        expect(forward.patterns.find(p => p.kind === 'regions')?.signals).toEqual([
            'at and ch: 50% of the products in common; they differ in currencies EUR and CHF/EUR, the default tax zone',
            'at and de: 100% of the products in common; they differ in the default tax zone',
            'ch and de: 50% of the products in common; they differ in currencies CHF/EUR and EUR, the default tax zone',
        ]);
        expect(forward.patterns.find(p => p.kind === 'touchpoints')?.signals).toEqual([
            'app and web: the same products and prices',
        ]);
        expect(
            forward.patterns.find(p => p.kind === 'b2bSegments')?.signals.map(s => s.split(':')[0]),
        ).toEqual(['education', 'wholesale']);
        expect(forward.patterns.find(p => p.kind === 'marketplace')?.signals).toEqual([
            'alices-wares: Seller + Store',
            'bobs-parts: Seller',
        ]);
        expect(forward.review.storeRolesWithGlobalOnlyPermissions?.map(r => r.roleCode)).toEqual([
            'alices-wares-admin',
            'bobs-parts-admin',
        ]);
        expect(forward.review.poolConflicts).toEqual([
            { entity: 'TestPoolThing', id: '2', pools: ['_tenant', 'acme', 'globex'] },
            { entity: 'TestPoolThing', id: '10', pools: ['acme', 'globex'] },
        ]);
    });
});

async function createV3Schema(queryRunner: QueryRunner) {
    for (const ddl of [
        `CREATE TABLE "channel" (
            "id" integer PRIMARY KEY AUTOINCREMENT,
            "code" varchar NOT NULL,
            "createdAt" varchar NOT NULL,
            "defaultCurrencyCode" varchar NOT NULL,
            "availableCurrencyCodes" text,
            "defaultLanguageCode" varchar NOT NULL,
            "availableLanguageCodes" text,
            "defaultTaxZoneId" integer
        )`,
        `CREATE TABLE "product" ("id" integer PRIMARY KEY, "deletedAt" datetime)`,
        `CREATE TABLE "product_translation" (
            "id" integer PRIMARY KEY AUTOINCREMENT,
            "baseId" integer NOT NULL,
            "languageCode" varchar NOT NULL,
            "slug" varchar
        )`,
        `CREATE TABLE "product_channels_channel" ("productId" integer NOT NULL, "channelId" integer NOT NULL)`,
        `CREATE TABLE "collection" ("id" integer PRIMARY KEY)`,
        `CREATE TABLE "collection_translation" (
            "id" integer PRIMARY KEY AUTOINCREMENT,
            "baseId" integer NOT NULL,
            "languageCode" varchar NOT NULL,
            "slug" varchar
        )`,
        `CREATE TABLE "collection_channels_channel" ("collectionId" integer NOT NULL, "channelId" integer NOT NULL)`,
        `CREATE TABLE "product_variant" (
            "id" integer PRIMARY KEY,
            "productId" integer NOT NULL,
            "sku" varchar NOT NULL,
            "deletedAt" datetime
        )`,
        `CREATE TABLE "product_variant_price" (
            "id" integer PRIMARY KEY AUTOINCREMENT,
            "variantId" integer NOT NULL,
            "channelId" integer NOT NULL,
            "currencyCode" varchar NOT NULL,
            "price" integer NOT NULL
        )`,
        `CREATE TABLE "promotion" ("id" integer PRIMARY KEY, "deletedAt" datetime)`,
        `CREATE TABLE "promotion_translation" (
            "id" integer PRIMARY KEY AUTOINCREMENT,
            "baseId" integer NOT NULL,
            "name" varchar
        )`,
        `CREATE TABLE "promotion_channels_channel" ("promotionId" integer NOT NULL, "channelId" integer NOT NULL)`,
        `CREATE TABLE "customer" ("id" integer PRIMARY KEY, "deletedAt" datetime, "userId" integer)`,
        `CREATE TABLE "customer_channels_channel" ("customerId" integer NOT NULL, "channelId" integer NOT NULL)`,
        `CREATE TABLE "administrator" ("id" integer PRIMARY KEY, "deletedAt" datetime, "userId" integer)`,
        `CREATE TABLE "user" ("id" integer PRIMARY KEY, "identifier" varchar NOT NULL, "deletedAt" datetime)`,
        `CREATE TABLE "role" ("id" integer PRIMARY KEY, "code" varchar NOT NULL, "permissions" text NOT NULL)`,
        `CREATE TABLE "user_roles_role" ("userId" integer NOT NULL, "roleId" integer NOT NULL)`,
        `CREATE TABLE "role_channels_channel" ("roleId" integer NOT NULL, "channelId" integer NOT NULL)`,
        `CREATE TABLE "api_key" ("id" integer PRIMARY KEY, "userId" integer NOT NULL)`,
        `CREATE TABLE "api_key_translation" (
            "id" integer PRIMARY KEY AUTOINCREMENT,
            "baseId" integer NOT NULL,
            "name" varchar
        )`,
        `CREATE TABLE "stock_location" ("id" integer PRIMARY KEY, "name" varchar NOT NULL)`,
        `CREATE TABLE "stock_location_channels_channel" ("stockLocationId" integer NOT NULL, "channelId" integer NOT NULL)`,
        `CREATE TABLE "shipping_method" ("id" integer PRIMARY KEY, "code" varchar NOT NULL, "deletedAt" datetime)`,
        `CREATE TABLE "shipping_method_channels_channel" ("shippingMethodId" integer NOT NULL, "channelId" integer NOT NULL)`,
        `CREATE TABLE "payment_method" ("id" integer PRIMARY KEY, "code" varchar NOT NULL)`,
        `CREATE TABLE "payment_method_channels_channel" ("paymentMethodId" integer NOT NULL, "channelId" integer NOT NULL)`,
    ]) {
        await queryRunner.query(ddl);
    }
}

describe('buildChannelsMigrationReport() multi-branch pattern detection', () => {
    async function runMultiBranchReport(options: {
        branchCodes: string[];
        differingPrices: boolean;
        ownStockLocations: boolean;
        ownStaffRoles: boolean;
    }) {
        const dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
        await dataSource.initialize();
        const queryRunner = dataSource.createQueryRunner();
        try {
            await createV3Schema(queryRunner);

            // __default_channel__ (head office) + physical branches sharing NP / NPR / en / 13% VAT tax zone
            const allCodes = ['__default_channel__', ...options.branchCodes];
            for (const [index, code] of allCodes.entries()) {
                const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
                await queryRunner.query(
                    `INSERT INTO "channel" (
                        "code", "createdAt", "defaultCurrencyCode", "availableCurrencyCodes",
                        "defaultLanguageCode", "availableLanguageCodes", "defaultTaxZoneId"
                    ) VALUES (?, ?, 'NPR', 'NPR', 'en', 'en', 1)`,
                    [code, createdAt],
                );
            }
            const channelRows: Array<{ id: number; code: string }> = await queryRunner.query(
                `SELECT "id", "code" FROM "channel"`,
            );
            const idOf = (code: string) => {
                const found = channelRows.find(r => r.code === code);
                if (!found) {
                    throw new Error(`Missing channel ${code}`);
                }
                return found.id;
            };

            // Shared catalog (products 1 & 2) and shared customer (customer 1) across all channels
            for (const id of [1, 2]) {
                await queryRunner.query(`INSERT INTO "product" ("id", "deletedAt") VALUES (?, NULL)`, [id]);
                await queryRunner.query(
                    `INSERT INTO "product_variant" ("id", "productId", "sku", "deletedAt") VALUES (?, ?, ?, NULL)`,
                    [id, id, `SKU-${id}`],
                );
                for (const code of allCodes) {
                    await queryRunner.query(
                        `INSERT INTO "product_channels_channel" ("productId", "channelId") VALUES (?, ?)`,
                        [id, idOf(code)],
                    );
                }
            }
            await queryRunner.query(
                `INSERT INTO "customer" ("id", "deletedAt", "userId") VALUES (1, NULL, NULL)`,
            );
            for (const code of allCodes) {
                await queryRunner.query(
                    `INSERT INTO "customer_channels_channel" ("customerId", "channelId") VALUES (1, ?)`,
                    [idOf(code)],
                );
            }

            // Prices: default channel has 1000 & 2000; branches either differ or match
            for (const [variantId, basePrice] of [
                [1, 1000],
                [2, 2000],
            ] as const) {
                await queryRunner.query(
                    `INSERT INTO "product_variant_price" ("variantId", "channelId", "currencyCode", "price") VALUES (?, ?, 'NPR', ?)`,
                    [variantId, idOf('__default_channel__'), basePrice],
                );
                for (const [idx, code] of options.branchCodes.entries()) {
                    const price = options.differingPrices ? basePrice + (idx + 1) * 50 : basePrice;
                    await queryRunner.query(
                        `INSERT INTO "product_variant_price" ("variantId", "channelId", "currencyCode", "price") VALUES (?, ?, 'NPR', ?)`,
                        [variantId, idOf(code), price],
                    );
                }
            }

            // StockLocations: either one dedicated location per branch (linked to __default_channel__ + branch)
            // or one shared warehouse across all branches
            if (options.ownStockLocations) {
                for (const [idx, code] of options.branchCodes.entries()) {
                    const locId = idx + 1;
                    await queryRunner.query(`INSERT INTO "stock_location" ("id", "name") VALUES (?, ?)`, [
                        locId,
                        `${code} Store`,
                    ]);
                    await queryRunner.query(
                        `INSERT INTO "stock_location_channels_channel" ("stockLocationId", "channelId") VALUES (?, ?)`,
                        [locId, idOf('__default_channel__')],
                    );
                    await queryRunner.query(
                        `INSERT INTO "stock_location_channels_channel" ("stockLocationId", "channelId") VALUES (?, ?)`,
                        [locId, idOf(code)],
                    );
                }
            } else {
                await queryRunner.query(
                    `INSERT INTO "stock_location" ("id", "name") VALUES (1, 'Central Warehouse')`,
                );
                for (const code of allCodes) {
                    await queryRunner.query(
                        `INSERT INTO "stock_location_channels_channel" ("stockLocationId", "channelId") VALUES (1, ?)`,
                        [idOf(code)],
                    );
                }
            }

            // Per-branch staff & rider Roles scoped to each branch Channel
            if (options.ownStaffRoles) {
                let nextId = 1;
                for (const code of options.branchCodes) {
                    for (const roleKind of ['staff', 'rider']) {
                        const id = nextId++;
                        await queryRunner.query(
                            `INSERT INTO "user" ("id", "identifier", "deletedAt") VALUES (?, ?, NULL)`,
                            [id, `${code}-${roleKind}@example.com`],
                        );
                        await queryRunner.query(
                            `INSERT INTO "administrator" ("id", "deletedAt", "userId") VALUES (?, NULL, ?)`,
                            [id, id],
                        );
                        await queryRunner.query(
                            `INSERT INTO "role" ("id", "code", "permissions") VALUES (?, ?, 'ReadOrder,UpdateOrder')`,
                            [id, `${code}-${roleKind}`],
                        );
                        await queryRunner.query(
                            `INSERT INTO "user_roles_role" ("userId", "roleId") VALUES (?, ?)`,
                            [id, id],
                        );
                        await queryRunner.query(
                            `INSERT INTO "role_channels_channel" ("roleId", "channelId") VALUES (?, ?)`,
                            [id, idOf(code)],
                        );
                    }
                }
            }

            return await buildChannelsMigrationReport(queryRunner, {}, { sellerChannels: [] });
        } finally {
            await queryRunner.release();
            await dataSource.destroy();
        }
    }

    it('classifies multi-branch channels with own StockLocations, Roles and differing prices as branches (not b2bSegments)', async () => {
        const branchCodes = ['branch-ktm', 'branch-lalitpur', 'branch-pokhara'];
        const report = await runMultiBranchReport({
            branchCodes,
            differingPrices: true,
            ownStockLocations: true,
            ownStaffRoles: true,
        });

        expect(report.patterns).toEqual([
            {
                kind: 'branches',
                channelCodes: ['branch-ktm', 'branch-lalitpur', 'branch-pokhara'],
                signals: [
                    'branch-ktm: 1 own StockLocation(s), 2 Channel-scoped Role(s), 2 of 2 prices differ from __default_channel__',
                    'branch-lalitpur: 1 own StockLocation(s), 2 Channel-scoped Role(s), 2 of 2 prices differ from __default_channel__',
                    'branch-pokhara: 1 own StockLocation(s), 2 Channel-scoped Role(s), 2 of 2 prices differ from __default_channel__',
                ],
                mergeInto: null,
                suggestion:
                    'Nothing to merge: they stay separate Stores so each branch keeps its own StockLocation, prices and Roles.',
            },
        ]);
        // Each branch StockLocation is linked only to __default_channel__ + that branch, so none is shared
        expect(report.review.sharedStockLocations).toEqual([]);
    });

    it('classifies multi-branch channels with identical prices as branches (not touchpoints)', async () => {
        const report = await runMultiBranchReport({
            branchCodes: ['branch-a', 'branch-b'],
            differingPrices: false,
            ownStockLocations: true,
            ownStaffRoles: false,
        });

        expect(report.patterns.map(p => [p.kind, p.channelCodes, p.mergeInto])).toEqual([
            ['branches', ['branch-a', 'branch-b'], null],
        ]);
        expect(report.review.sharedStockLocations).toEqual([]);
    });

    it('classifies multi-branch channels with shared StockLocation but distinct per-branch Roles as branches', async () => {
        const report = await runMultiBranchReport({
            branchCodes: ['branch-a', 'branch-b'],
            differingPrices: true,
            ownStockLocations: false,
            ownStaffRoles: true,
        });

        expect(report.patterns.map(p => [p.kind, p.channelCodes, p.mergeInto])).toEqual([
            ['branches', ['branch-a', 'branch-b'], null],
        ]);
        expect(report.review.sharedStockLocations.map(l => l.ownerChannelCode)).toEqual([
            '__default_channel__',
        ]);
    });

    it('does not treat API-key-only roles as branch Roles (keeps b2bSegments and touchpoints intact)', async () => {
        const dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
        await dataSource.initialize();
        const queryRunner = dataSource.createQueryRunner();
        try {
            await createV3Schema(queryRunner);
            for (const [index, code] of [
                '__default_channel__',
                'app',
                'education',
                'web',
                'wholesale',
            ].entries()) {
                await queryRunner.query(
                    `INSERT INTO "channel" (
                        "code", "createdAt", "defaultCurrencyCode", "availableCurrencyCodes",
                        "defaultLanguageCode", "availableLanguageCodes", "defaultTaxZoneId"
                    ) VALUES (?, ?, 'USD', 'USD', 'en', 'en', 1)`,
                    [code, new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString()],
                );
            }
            const channelRows: Array<{ id: number; code: string }> = await queryRunner.query(
                `SELECT "id", "code" FROM "channel"`,
            );
            const idOf = (code: string) => {
                const found = channelRows.find(r => r.code === code);
                if (!found) {
                    throw new Error(`Missing channel ${code}`);
                }
                return found.id;
            };

            // Products: 1 for default, wholesale & education; 2 for app & web
            for (const id of [1, 2]) {
                await queryRunner.query(`INSERT INTO "product" ("id", "deletedAt") VALUES (?, NULL)`, [id]);
                await queryRunner.query(
                    `INSERT INTO "product_variant" ("id", "productId", "sku", "deletedAt") VALUES (?, ?, ?, NULL)`,
                    [id, id, `SKU-${id}`],
                );
            }
            for (const [productId, code] of [
                [1, '__default_channel__'],
                [1, 'education'],
                [1, 'wholesale'],
                [2, 'app'],
                [2, 'web'],
            ] as const) {
                await queryRunner.query(
                    `INSERT INTO "product_channels_channel" ("productId", "channelId") VALUES (?, ?)`,
                    [productId, idOf(code)],
                );
            }
            for (const [variantId, code, price] of [
                [1, '__default_channel__', 1000],
                [1, 'education', 900],
                [1, 'wholesale', 700],
                [2, 'app', 1500],
                [2, 'web', 1500],
            ] as const) {
                await queryRunner.query(
                    `INSERT INTO "product_variant_price" ("variantId", "channelId", "currencyCode", "price") VALUES (?, ?, 'USD', ?)`,
                    [variantId, idOf(code), price],
                );
            }
            await queryRunner.query(
                `INSERT INTO "customer" ("id", "deletedAt", "userId") VALUES (1, NULL, NULL), (2, NULL, NULL)`,
            );
            await queryRunner.query(
                `INSERT INTO "customer_channels_channel" ("customerId", "channelId") VALUES (1, ?), (2, ?)`,
                [idOf('wholesale'), idOf('education')],
            );

            // Touchpoints: shared warehouse + one pickup point on app only (like touchpoints fixture)
            await queryRunner.query(
                `INSERT INTO "stock_location" ("id", "name") VALUES (1, 'Shared Warehouse'), (2, 'App Pickup')`,
            );
            for (const [locId, code] of [
                [1, '__default_channel__'],
                [1, 'app'],
                [1, 'web'],
                [2, '__default_channel__'],
                [2, 'app'],
            ] as const) {
                await queryRunner.query(
                    `INSERT INTO "stock_location_channels_channel" ("stockLocationId", "channelId") VALUES (?, ?)`,
                    [locId, idOf(code)],
                );
            }

            // API-key-only roles on app and wholesale
            for (const [id, code] of [
                [1, 'app'],
                [2, 'wholesale'],
            ] as const) {
                await queryRunner.query(
                    `INSERT INTO "user" ("id", "identifier", "deletedAt") VALUES (?, ?, NULL)`,
                    [id, `api-key-user-${id}`],
                );
                await queryRunner.query(`INSERT INTO "api_key" ("id", "userId") VALUES (?, ?)`, [id, id]);
                await queryRunner.query(
                    `INSERT INTO "role" ("id", "code", "permissions") VALUES (?, ?, 'ReadCatalog')`,
                    [id, `${code}-api-key`],
                );
                await queryRunner.query(`INSERT INTO "user_roles_role" ("userId", "roleId") VALUES (?, ?)`, [
                    id,
                    id,
                ]);
                await queryRunner.query(
                    `INSERT INTO "role_channels_channel" ("roleId", "channelId") VALUES (?, ?)`,
                    [id, idOf(code)],
                );
            }

            const report = await buildChannelsMigrationReport(queryRunner, {}, { sellerChannels: [] });
            expect(report.patterns.map(p => [p.kind, p.channelCodes, p.mergeInto])).toEqual([
                ['touchpoints', ['app', 'web'], 'salesChannels'],
                ['b2bSegments', ['education', 'wholesale'], 'priceLists'],
            ]);
        } finally {
            await queryRunner.release();
            await dataSource.destroy();
        }
    });
});

describe('buildChannelsMigrationReport() SKU conflicts', () => {
    // A Seller with two Channels owns the Products of both, so their SKUs conflict
    it('compares the SKUs of a Seller across its Channels', async () => {
        const dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
        await dataSource.initialize();
        const queryRunner = dataSource.createQueryRunner();
        try {
            await createV3Schema(queryRunner);
            const codes = ['__default_channel__', 'seller-a', 'seller-b', 'shop'];
            for (const [index, code] of codes.entries()) {
                await queryRunner.query(
                    `INSERT INTO "channel" (
                        "id", "code", "createdAt", "defaultCurrencyCode", "availableCurrencyCodes",
                        "defaultLanguageCode", "availableLanguageCodes", "defaultTaxZoneId"
                    ) VALUES (?, ?, ?, 'USD', 'USD', 'en', 'en', 1)`,
                    [index + 1, code, new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString()],
                );
            }
            // Products 1 and 2 are in one Channel each of the Seller, product 3 in a Store's
            for (const [productId, channelId] of [
                [1, 2],
                [2, 3],
                [3, 4],
            ]) {
                await queryRunner.query(`INSERT INTO "product" ("id", "deletedAt") VALUES (?, NULL)`, [
                    productId,
                ]);
                await queryRunner.query(
                    `INSERT INTO "product_variant" ("id", "productId", "sku", "deletedAt") VALUES (?, ?, 'DUP', NULL)`,
                    [productId, productId],
                );
                await queryRunner.query(
                    `INSERT INTO "product_channels_channel" ("productId", "channelId") VALUES (?, ?)`,
                    [productId, channelId],
                );
            }
            const sellerChannel = (code: string, channelId: string): SellerChannelClassification => ({
                code,
                channelId,
                sellerId: '7',
                kind: 'seller',
                detectedKind: 'seller',
                signals: null,
            });
            const report = await buildChannelsMigrationReport(
                queryRunner,
                {},
                { sellerChannels: [sellerChannel('seller-a', '2'), sellerChannel('seller-b', '3')] },
            );
            expect(report.review.skuConflicts).toEqual([
                { owner: 'Seller of seller-a, seller-b', sku: 'DUP', variantIds: ['1', '2'] },
            ]);
        } finally {
            await queryRunner.release();
            await dataSource.destroy();
        }
    });
});
