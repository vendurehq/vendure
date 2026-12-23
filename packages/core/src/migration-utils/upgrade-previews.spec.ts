import fs from 'node:fs';
import path from 'node:path';
import type { Driver, ObjectLiteral, QueryRunner } from 'typeorm';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { escapeQueryWithParameters } from './migration-sql';
import { assertV3Database, runUpgradePreviews, UPGRADE_PREVIEW_NAMES } from './upgrade-previews';
import {
    V39_QUOTE_COLUMNS,
    V4_UPGRADE_LAYOUT_1_COLUMNS,
    V4_UPGRADE_LAYOUT_INDEX,
    V4_UPGRADE_LAYOUT_TABLES,
} from './v4_0_order_pricing_preview';

/**
 * The statements of the v3.7 schema. With an `entityPrefix`, only the tables, with the prefix: the
 * indices and foreign keys name the tables without it, so a prefixed database needs
 * `PRAGMA foreign_keys = OFF`.
 */
function v3SchemaStatements(prefix = ''): string[] {
    return fs
        .readFileSync(path.join(__dirname, '__fixtures__/v3.7-sqlite-schema.sql'), 'utf-8')
        .split('\n')
        .filter(line => !line.startsWith('--'))
        .join('\n')
        .split(/;\n/)
        .filter(statement => statement.trim() && (!prefix || statement.startsWith('CREATE TABLE')))
        .map(statement => statement.replace(/^CREATE TABLE "/, `CREATE TABLE "${prefix}`));
}

/**
 * Inserts a row, with a value for every NOT NULL column without a default which `values` leaves
 * out, so that the seed names only the columns the previews read.
 */
async function insert(queryRunner: QueryRunner, table: string, values: Record<string, unknown>) {
    const columns: Array<{ name: string; type: string; notnull: number; dflt_value: unknown; pk: number }> =
        await queryRunner.query(`PRAGMA table_info("${table}")`);
    const row: Record<string, unknown> = { ...values };
    for (const column of columns) {
        if (column.name in row || !column.notnull || column.dflt_value != null || column.pk) {
            continue;
        }
        row[column.name] = /int|boolean/i.test(column.type) ? 0 : '';
    }
    const names = Object.keys(row);
    await queryRunner.query(
        `INSERT INTO "${table}" (${names.map(n => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
        names.map(n => row[n]),
    );
}

/**
 * A small v3 shop: a default Channel, a region Channel `de` with two currencies, and the Channel
 * `bobs` of a marketplace Seller, whose ProductVariant is in its Channel and the default Channel
 * only, with a seller Order and no Customers of its own.
 */
async function seedV3Shop(queryRunner: QueryRunner, prefix = '') {
    const q = (table: string, values: Record<string, unknown>) => insert(queryRunner, prefix + table, values);
    await q('seller', { id: 1, name: 'Default seller' });
    await q('seller', { id: 2, name: 'Bob' });
    const channel = { defaultLanguageCode: 'en', availableLanguageCodes: 'en', pricesIncludeTax: 0 };
    await q('channel', {
        ...channel,
        id: 1,
        code: '__default_channel__',
        token: 'default',
        sellerId: 1,
        defaultCurrencyCode: 'USD',
        availableCurrencyCodes: 'USD',
    });
    await q('channel', {
        ...channel,
        id: 2,
        code: 'de',
        token: 'de',
        sellerId: 1,
        defaultCurrencyCode: 'EUR',
        availableCurrencyCodes: 'EUR,CHF',
        outOfStockThreshold: 2,
    });
    await q('channel', {
        ...channel,
        id: 3,
        code: 'bobs',
        token: 'bobs',
        sellerId: 2,
        defaultCurrencyCode: 'USD',
        availableCurrencyCodes: 'USD',
    });
    await q('global_settings', { availableLanguages: 'en', trackInventory: 0, outOfStockThreshold: 0 });
    for (const [id, slug, channelIds] of [
        [1, 'shirt', [1, 2]],
        [2, 'parts', [1, 3]],
    ] as const) {
        await q('product', { id, enabled: 1 });
        await q('product_translation', { languageCode: 'en', name: slug, slug, description: '', baseId: id });
        await q('product_variant', { id, productId: id, sku: `SKU-${id}`, enabled: 1 });
        for (const channelId of channelIds) {
            await q('product_channels_channel', { productId: id, channelId });
            await q('product_variant_channels_channel', { productVariantId: id, channelId });
            await q('product_variant_price', {
                variantId: id,
                channelId,
                price: 1000,
                currencyCode: channelId === 2 ? 'EUR' : 'USD',
            });
        }
    }
    await q('role', { id: 1, code: '__super_admin_role__', description: '', permissions: 'SuperAdmin' });
    await q('role', { id: 2, code: '__customer_role__', description: '', permissions: 'Authenticated' });
    await q('role', { id: 3, code: 'de-editor', description: '', permissions: 'ReadCatalog,UpdateChannel' });
    for (const [roleId, channelId] of [
        [1, 1],
        [2, 1],
        [3, 2],
    ]) {
        await q('role_channels_channel', { roleId, channelId });
    }
    await q('user', { id: 1, identifier: 'superadmin', verified: 1 });
    await q('user', { id: 2, identifier: 'editor@example.com', verified: 1 });
    await q('administrator', {
        userId: 1,
        firstName: 'Super',
        lastName: 'Admin',
        emailAddress: 'superadmin',
    });
    await q('administrator', {
        userId: 2,
        firstName: 'De',
        lastName: 'Editor',
        emailAddress: 'editor@example.com',
    });
    await q('user_roles_role', { userId: 1, roleId: 1 });
    await q('user_roles_role', { userId: 2, roleId: 3 });
    await q('customer', { id: 1, firstName: 'Ann', lastName: 'Buyer', emailAddress: 'ann@example.com' });
    await q('customer_channels_channel', { customerId: 1, channelId: 1 });
    await q('customer_channels_channel', { customerId: 1, channelId: 2 });
    const order = { state: 'PaymentSettled', couponCodes: '', shippingAddress: '{}', billingAddress: '{}' };
    // An Order of `de`, an aggregate Order of the default Channel, and the seller Order of Bob
    await q('order', { ...order, id: 1, code: 'O1', currencyCode: 'EUR', customerId: 1 });
    await q('order_channels_channel', { orderId: 1, channelId: 1 });
    await q('order_channels_channel', { orderId: 1, channelId: 2 });
    await q('order', { ...order, id: 2, code: 'O2', currencyCode: 'USD', customerId: 1 });
    await q('order_channels_channel', { orderId: 2, channelId: 1 });
    await q('order', {
        ...order,
        id: 3,
        code: 'O3',
        type: 'Seller',
        aggregateOrderId: 2,
        currencyCode: 'USD',
    });
    await q('order_channels_channel', { orderId: 3, channelId: 3 });
    await q('order_line', {
        orderId: 2,
        productVariantId: 2,
        sellerChannelId: 3,
        quantity: 1,
        listPrice: 1000,
        listPriceIncludesTax: 0,
        adjustments: '[]',
        taxLines: '[]',
    });
    await q('order_line', {
        orderId: 3,
        productVariantId: 2,
        sellerChannelId: 3,
        quantity: 1,
        listPrice: 1000,
        listPriceIncludesTax: 0,
        adjustments: '[]',
        taxLines: '[]',
    });
}

describe('runUpgradePreviews() on a v3.7 database', () => {
    let dataSource: DataSource;
    let queryRunner: QueryRunner;

    beforeEach(async () => {
        // No entities: the CLI runs the previews on a connection of a v3 project, without them
        dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [] });
        await dataSource.initialize();
        queryRunner = dataSource.createQueryRunner();
        for (const statement of v3SchemaStatements()) {
            await queryRunner.query(statement);
        }
        await seedV3Shop(queryRunner);
    });

    afterEach(async () => {
        await queryRunner.release();
        await dataSource.destroy();
    });

    it('runs every preview without writing', async () => {
        // Any write of the connection fails from here on
        await queryRunner.query('PRAGMA query_only = ON');
        const previews = await runUpgradePreviews(queryRunner);

        expect(Object.keys(previews).sort()).toEqual([...UPGRADE_PREVIEW_NAMES].sort());
        const { channels, roleAssignments } = previews;
        if (!channels || !roleAssignments) {
            throw new Error('The channels and role assignment previews did not run');
        }
        expect(channels.before).toEqual({
            channels: 3,
            orders: 3,
            customers: 1,
            productAssignments: 4,
            variantAssignments: 4,
            collectionAssignments: 0,
            prices: 4,
        });
        expect(channels.sellerChannels.map(c => [c.code, c.kind])).toEqual([
            ['de', 'store'],
            ['bobs', 'seller'],
        ]);
        // Bob's Channel gets no Store, `de` gets a Market for each of its currencies
        expect(channels.after).toEqual({
            stores: 2,
            markets: 3,
            salesChannels: 3,
            // The seller Order counts in the Store of its aggregate Order
            ordersByStore: { __default_channel__: 2, de: 1 },
            sellerListings: 1,
        });
        expect(channels.report.patterns.map(p => p.kind)).toContain('marketplace');
        expect(roleAssignments.migration.assignmentCount).toBe(channels.roleAssignments);
        expect(previews.slugConflicts).toEqual([]);
        // SQLite has no timestamptz conversion
        expect(previews.timestamptz).toEqual({
            sessionTimezone: 'UTC',
            processTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            columns: [],
            offsetByMonth: [],
            mismatches: [],
            partitionKeyColumns: [],
        });
        expect(previews.orderPricing).toEqual({
            orders: 3,
            detachedShippingLines: 0,
            detachedOrderLines: 0,
            detachedSurcharges: 0,
            v38: { ran: false, rescaledLines: 0 },
            v39QuoteColumns: false,
            upgradePlugin: { layout: undefined, missing: [], stagedOrders: 0 },
        });
        expect(previews.stockSettings).toEqual({
            trackInventory: {
                globalValue: false,
                channelsToOverwrite: [
                    { code: '__default_channel__', value: true },
                    { code: 'bobs', value: true },
                    { code: 'de', value: true },
                ],
            },
            outOfStockThreshold: { globalValue: 0, channelsToOverwrite: [{ code: 'de', value: 2 }] },
        });
    });

    it('runs only the previews of `only`', async () => {
        const previews = await runUpgradePreviews(queryRunner, { only: ['orderPricing', 'slugConflicts'] });

        expect(Object.keys(previews).sort()).toEqual(['orderPricing', 'slugConflicts']);
    });

    it('refuses an unknown preview', async () => {
        await expect(runUpgradePreviews(queryRunner, { only: ['nope' as any] })).rejects.toThrow(
            'There is no upgrade preview "nope"',
        );
    });

    it('refuses a database which the v4 migration has changed', async () => {
        await queryRunner.query(`CREATE TABLE "store" ("id" integer PRIMARY KEY)`);

        await expect(assertV3Database(queryRunner)).rejects.toThrow('This database has no v3 Channels');
        await expect(runUpgradePreviews(queryRunner)).rejects.toThrow('This database has no v3 Channels');
    });

    it('applies the entityPrefix to every preview', async () => {
        const prefixed = new DataSource({
            type: 'better-sqlite3',
            database: ':memory:',
            entities: [],
            entityPrefix: 'vdr_',
        });
        await prefixed.initialize();
        const prefixedRunner = prefixed.createQueryRunner();
        try {
            for (const statement of v3SchemaStatements('vdr_')) {
                await prefixedRunner.query(statement);
            }
            // The foreign keys name the tables without the prefix
            await prefixedRunner.query('PRAGMA foreign_keys = OFF');
            await seedV3Shop(prefixedRunner, 'vdr_');

            expect(await runUpgradePreviews(prefixedRunner)).toEqual(await runUpgradePreviews(queryRunner));
        } finally {
            await prefixedRunner.release();
            await prefixed.destroy();
        }
    });

    it('counts the lines of the 3.8 rescale and finds the quote columns of 3.9', async () => {
        await queryRunner.query(`ALTER TABLE "order" ADD COLUMN "pricingUpdatedAt" datetime`);
        for (const column of V39_QUOTE_COLUMNS) {
            await queryRunner.query(`ALTER TABLE "order_line" ADD COLUMN "${column.name}" integer`);
        }
        // Order 2 was priced by 3.8 from February on
        await queryRunner.query(
            `UPDATE "order" SET "pricingUpdatedAt" = '2026-02-01 00:00:00' WHERE "id" = 2`,
        );
        const promotion = JSON.stringify([{ type: 'PROMOTION', amount: -100 }]);
        const line = { productVariantId: 1, listPrice: 1000, listPriceIncludesTax: 0, taxLines: '[]' };
        // Partly cancelled with an item promotion: in January, before 3.8, and in March, after it
        for (const [id, orderId, cancelledAt] of [
            [10, 1, '2026-01-15 00:00:00'],
            [11, 2, '2026-03-15 00:00:00'],
        ] as const) {
            await insert(queryRunner, 'order_line', {
                ...line,
                id,
                orderId,
                quantity: 1,
                orderPlacedQuantity: 2,
                adjustments: promotion,
            });
            await insert(queryRunner, 'history_entry', {
                orderId,
                type: 'ORDER_CANCELLATION',
                isPublic: 0,
                data: '{}',
                discriminator: 'OrderHistoryEntry',
                createdAt: cancelledAt,
            });
        }
        // Not reduced: the 3.8 rescale did not change it
        await insert(queryRunner, 'order_line', {
            ...line,
            orderId: 1,
            quantity: 2,
            orderPlacedQuantity: 2,
            adjustments: promotion,
        });

        const { orderPricing } = await runUpgradePreviews(queryRunner, { only: ['orderPricing'] });

        expect(orderPricing?.v38).toEqual({ ran: true, rescaledLines: 1 });
        expect(orderPricing?.v39QuoteColumns).toBe(true);
    });

    it('reads the layout of the upgrade plugin, whole and in part', async () => {
        const tables: Record<string, string> = {
            Order: 'order',
            OrderLine: 'order_line',
            ShippingLine: 'shipping_line',
            Surcharge: 'surcharge',
            OrderLineReference: 'order_line_reference',
        };
        for (const column of V4_UPGRADE_LAYOUT_1_COLUMNS) {
            await queryRunner.query(
                `ALTER TABLE "${tables[column.entity]}" ADD COLUMN "${column.propertyName}" text`,
            );
        }
        await queryRunner.query(
            `CREATE UNIQUE INDEX "${V4_UPGRADE_LAYOUT_INDEX}" ON "order_line" ("orderId", "v4PricingKey")`,
        );
        for (const table of V4_UPGRADE_LAYOUT_TABLES) {
            await queryRunner.query(`CREATE TABLE "${table}" ("id" integer PRIMARY KEY)`);
        }
        await queryRunner.query(`UPDATE "order" SET "v4Total" = '1000' WHERE "id" = 1`);

        expect(
            (await runUpgradePreviews(queryRunner, { only: ['orderPricing'] })).orderPricing?.upgradePlugin,
        ).toEqual({
            layout: 1,
            missing: [],
            stagedOrders: 1,
        });

        await queryRunner.query(`DROP INDEX "${V4_UPGRADE_LAYOUT_INDEX}"`);
        await queryRunner.query(`DROP TABLE "${V4_UPGRADE_LAYOUT_TABLES[0]}"`);

        expect(
            (await runUpgradePreviews(queryRunner, { only: ['orderPricing'] })).orderPricing?.upgradePlugin,
        ).toEqual({
            layout: undefined,
            missing: [`the index ${V4_UPGRADE_LAYOUT_INDEX}`, `the table ${V4_UPGRADE_LAYOUT_TABLES[0]}`],
            stagedOrders: 1,
        });
    });
});

describe('escapeQueryWithParameters()', () => {
    it('passes the native parameters which TypeORM 0.3 requires', () => {
        const calls: unknown[][] = [];
        const driver = {
            escapeQueryWithParameters(
                sql: string,
                parameters: ObjectLiteral,
                nativeParameters: ObjectLiteral,
            ) {
                calls.push([sql, parameters, nativeParameters]);
                // As TypeORM 0.3 does
                Object.keys(nativeParameters);
                return [sql, [parameters.id]];
            },
        } as unknown as Driver;

        expect(escapeQueryWithParameters(driver, 'SELECT :id', { id: 1 })).toEqual(['SELECT :id', [1]]);
        expect(calls).toEqual([['SELECT :id', { id: 1 }, {}]]);
    });
});
