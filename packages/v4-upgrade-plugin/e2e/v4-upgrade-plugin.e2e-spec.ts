/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { manualFulfillmentHandler, mergeConfig, TransactionalConnection } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'node:path';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';
import { testSuccessfulPaymentMethod } from '../../core/e2e/fixtures/test-payment-methods';
import {
    adminTransitionToStateDocument,
    cancelOrderDocument,
    createFulfillmentDocument,
    getOrderDocument,
    getOrderListDocument,
    modifyOrderDocument,
} from '../../core/e2e/graphql/shared-definitions';
import { addItemToOrderDocument, setCustomerDocument } from '../../core/e2e/graphql/shop-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from '../../core/e2e/utils/test-order-utils';
import { V4_UPGRADE_LAYOUT_1, V4StagedSurcharge, V4UpgradePlugin, V4UpgradeState } from '../index';

// OSS-1818: a 3.x server with the plugin has every column of layout 1, and neither `synchronize` nor
// the migration generator touches them.
const LAYOUT = V4_UPGRADE_LAYOUT_1;
const ENTITIES = [...new Set(LAYOUT.columns.map(c => c.entity))];

// Two orders, the larger one modified (a -100 surcharge) and partly cancelled.
const LARGER = {
    subTotal: 269700,
    subTotalWithTax: 323660,
    shipping: 1000,
    shippingWithTax: 1000,
    total: 270700,
    totalWithTax: 324660,
};
const SMALLER = {
    subTotal: 219900,
    subTotalWithTax: 263880,
    shipping: 1000,
    shippingWithTax: 1000,
    total: 220900,
    totalWithTax: 264880,
};

describe('V4UpgradePlugin', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
            plugins: [V4UpgradePlugin],
        }),
    );
    let dataSource: DataSource;

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                paymentMethods: [
                    {
                        name: testSuccessfulPaymentMethod.code,
                        handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                    },
                ],
            },
            productsCsvPath: path.join(__dirname, '../../core/e2e/fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        dataSource = server.app.get(TransactionalConnection).rawConnection;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    const tableOf = (entity: string) => dataSource.getMetadata(entity).tableName;
    /** The database name that the naming strategy gives a staging property. */
    const columnOf = (entity: string, propertyName: string) =>
        dataSource.getMetadata(entity).findColumnWithPropertyName(propertyName)!.databaseName;

    // Reading a table's indices and foreign keys from INFORMATION_SCHEMA takes seconds per table on
    // a MySQL or MariaDB server that holds many schemas, as CI's shared server does (every package's
    // e2e databases). The tests that read several tables, or synchronize, get more than 30 s.
    const SCHEMA_READ_TIMEOUT_MS = 120_000;

    async function tableColumns(tableName: string) {
        const queryRunner = dataSource.createQueryRunner();
        try {
            const table = await queryRunner.getTable(tableName);
            return table!;
        } finally {
            await queryRunner.release();
        }
    }

    it('has every column of the layout, nullable and without a default', async () => {
        const missing: string[] = [];
        // Loading a table is slow on MariaDB, so load each table once rather than once per column.
        const tables = new Map<string, Awaited<ReturnType<typeof tableColumns>>>();
        for (const entity of ENTITIES) {
            tables.set(entity, await tableColumns(tableOf(entity)));
        }
        for (const column of LAYOUT.columns) {
            const name = `${column.entity}.${column.propertyName}`;
            const found = tables
                .get(column.entity)!
                .columns.find(c => c.name === columnOf(column.entity, column.propertyName));
            if (!found) {
                missing.push(name);
                continue;
            }
            expect(found.isNullable, name).toBe(true);
            expect(found.default ?? null, name).toBeNull();
        }
        expect(missing).toEqual([]);
    }, SCHEMA_READ_TIMEOUT_MS);

    it('has the named unique index on the order and the pricing key', async () => {
        const table = await tableColumns(tableOf('OrderLine'));
        const index = table.indices.find(i => i.name === 'IDX_v4_order_line_pricing_key');
        expect(index?.isUnique).toBe(true);
        expect([...index!.columnNames].sort()).toEqual(
            [columnOf('OrderLine', 'order'), columnOf('OrderLine', 'v4PricingKey')].sort(),
        );
    });

    it('has the staging table for surcharges, with the column types of a v4 surcharge', async () => {
        const table = await tableColumns('v4_staged_surcharge');
        // Normalised across Postgres, MySQL, MariaDB and SQLite.
        const typeOf = (type: string) =>
            /char/.test(type)
                ? 'string'
                : /text|json/.test(type)
                  ? 'text'
                  : /bool|tinyint/.test(type)
                    ? 'boolean'
                    : /int/.test(type)
                      ? 'integer'
                      : /time|date/.test(type)
                        ? 'datetime'
                        : type;
        const columns = Object.fromEntries(
            table.columns.map(c => [c.name, `${typeOf(c.type)}${c.isNullable ? ' null' : ''}`]),
        );
        expect(columns).toEqual({
            id: 'integer',
            createdAt: 'datetime',
            updatedAt: 'datetime',
            orderId: 'integer null',
            description: 'string',
            sku: 'string',
            listPrice: 'integer',
            listPriceIncludesTax: 'boolean',
            taxLines: 'text',
            type: 'string',
            source: 'string null',
            price: 'integer',
            priceWithTax: 'integer',
        });
    });

    it('has the state table', async () => {
        const table = await tableColumns('v4_upgrade_state');
        // TypeORM reads MySQL's columns in no fixed order.
        const columns = table.columns
            .map(c => [c.name, c.isNullable, c.isPrimary])
            .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
        expect(columns).toEqual([
            ['key', false, true],
            ['updatedAt', false, false],
            ['value', true, false],
        ]);
    });

    it('the migration generator proposes nothing', async () => {
        const sqlInMemory = await dataSource.driver.createSchemaBuilder().log();
        expect(sqlInMemory.upQueries.map(q => q.query)).toEqual([]);
    });

    it('synchronize keeps every column', async () => {
        await dataSource.synchronize();
        for (const entity of ENTITIES) {
            const names = (await tableColumns(tableOf(entity))).columns.map(c => c.name);
            for (const column of LAYOUT.columns.filter(c => c.entity === entity)) {
                expect(names, `${entity}.${column.propertyName}`).toContain(
                    columnOf(entity, column.propertyName),
                );
            }
        }
        const sqlInMemory = await dataSource.driver.createSchemaBuilder().log();
        expect(sqlInMemory.upQueries.map(q => q.query)).toEqual([]);
    }, SCHEMA_READ_TIMEOUT_MS);

    describe('orders', () => {
        const ids = { larger: '', smaller: '' };

        async function placeOrder(email: string, items: Array<[string, number]>) {
            await shopClient.asAnonymousUser();
            for (const [productVariantId, quantity] of items) {
                await shopClient.query(addItemToOrderDocument, { productVariantId, quantity });
            }
            await shopClient.query(setCustomerDocument, {
                input: { emailAddress: email, firstName: 'V4', lastName: 'Upgrade' },
            });
            const id = (await proceedToArrangingPayment(shopClient)) as string;
            await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            return id;
        }

        beforeAll(async () => {
            ids.larger = await placeOrder('larger@test.com', [
                ['T_1', 2],
                ['T_2', 1],
            ]);
            ids.smaller = await placeOrder('smaller@test.com', [['T_3', 1]]);

            // A surcharge (through an order modification) and a cancellation, so every table of the
            // layout has a row that 3.x wrote.
            const { order } = await adminClient.query(getOrderDocument, { id: ids.larger });
            await adminClient.query(adminTransitionToStateDocument, { id: ids.larger, state: 'Modifying' });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: ids.larger,
                    surcharges: [{ price: -100, priceIncludesTax: true, description: 'Goodwill' }],
                    refund: { paymentId: order!.payments![0].id, reason: 'goodwill' },
                },
            });
            expect((modifyOrder as any).id).toBe(ids.larger);
            await adminClient.query(adminTransitionToStateDocument, {
                id: ids.larger,
                state: 'PaymentSettled',
            });
            const lineId = order!.lines.find(l => l.quantity === 2)!.id;
            const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                input: { orderId: ids.larger, lines: [{ orderLineId: lineId, quantity: 1 }] },
            });
            expect((cancelOrder as any).id).toBe(ids.larger);

            // A fulfillment writes an `order_line_reference` row on every 3.x version.
            const { addFulfillmentToOrder } = await adminClient.query(createFulfillmentDocument, {
                input: {
                    lines: [{ orderLineId: order!.lines.find(l => l.quantity === 1)!.id, quantity: 1 }],
                    handler: {
                        code: manualFulfillmentHandler.code,
                        arguments: [
                            { name: 'method', value: 'Test' },
                            { name: 'trackingCode', value: 'V4' },
                        ],
                    },
                },
            });
            expect((addFulfillmentToOrder as any).id).toBeDefined();
        }, TEST_SETUP_TIMEOUT_MS);

        it('computes the totals as before', async () => {
            const totals = async (id: string) => {
                const { order } = await adminClient.query(getOrderDocument, { id });
                const { subTotal, subTotalWithTax, shipping, shippingWithTax, total, totalWithTax } = order!;
                return { subTotal, subTotalWithTax, shipping, shippingWithTax, total, totalWithTax };
            };
            expect(await totals(ids.larger)).toEqual(LARGER);
            expect(await totals(ids.smaller)).toEqual(SMALLER);
        });

        it('sorts orders by the calculated totals', async () => {
            const sorted = async (sort: Record<string, 'ASC' | 'DESC'>) =>
                (await adminClient.query(getOrderListDocument, { options: { sort } })).orders.items.map(
                    o => o.id,
                );
            expect(await sorted({ total: 'ASC' })).toEqual([ids.smaller, ids.larger]);
            expect(await sorted({ total: 'DESC' })).toEqual([ids.larger, ids.smaller]);
            expect(await sorted({ totalWithTax: 'ASC' })).toEqual([ids.smaller, ids.larger]);
            expect(await sorted({ totalWithTax: 'DESC' })).toEqual([ids.larger, ids.smaller]);
        });

        it('filters orders by the calculated totals', async () => {
            const filtered = async (filter: Record<string, { gt: number }>) =>
                (await adminClient.query(getOrderListDocument, { options: { filter } })).orders.items.map(
                    o => o.id,
                );
            expect(await filtered({ total: { gt: SMALLER.total } })).toEqual([ids.larger]);
            expect(await filtered({ totalWithTax: { gt: SMALLER.totalWithTax } })).toEqual([ids.larger]);
        });

        it('leaves every staging column null', async () => {
            for (const entity of ENTITIES) {
                const listed = LAYOUT.columns.filter(c => c.entity === entity);
                const qb = dataSource.createQueryBuilder(dataSource.getMetadata(entity).target, 't');
                qb.select('t.id', 'id');
                for (const [k, column] of listed.entries()) {
                    qb.addSelect(
                        `t.${dataSource.driver.escape(columnOf(entity, column.propertyName))}`,
                        `c${k}`,
                    );
                }
                const rows: Array<Record<string, unknown>> = await qb.getRawMany();
                expect(rows.length, entity).toBeGreaterThan(0);
                for (const row of rows) {
                    const set = listed.filter((c, k) => row[`c${k}`] !== null).map(c => c.propertyName);
                    expect(set, entity).toEqual([]);
                }
            }
            expect(await dataSource.getRepository(V4StagedSurcharge).count()).toBe(0);
            expect(await dataSource.getRepository(V4UpgradeState).count()).toBe(0);
        });

        it('stores a staged surcharge', async () => {
            const repository = dataSource.getRepository(V4StagedSurcharge);
            const staged = await repository.save(
                new V4StagedSurcharge({
                    order: { id: ids.smaller.replace('T_', '') },
                    description: 'v3 migration difference',
                    sku: 'V3_MIGRATION_DIFFERENCE',
                    listPrice: 1,
                    listPriceIncludesTax: false,
                    taxLines: [],
                    type: 'surcharge',
                    source: 'intent',
                    price: 1,
                    priceWithTax: 1,
                }),
            );
            expect(await repository.count({ where: { id: staged.id } })).toBe(1);
        });

        it('stores a state value', async () => {
            const repository = dataSource.getRepository(V4UpgradeState);
            await repository.save({ key: 'fill', value: { highWaterMark: '2026-12-01T00:00:00.000Z' } });
            expect((await repository.findOneByOrFail({ key: 'fill' })).value).toEqual({
                highWaterMark: '2026-12-01T00:00:00.000Z',
            });
        });
    });
});
