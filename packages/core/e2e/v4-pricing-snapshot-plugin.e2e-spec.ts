/* eslint-disable @typescript-eslint/no-non-null-assertion */
import {
    mergeConfig,
    TransactionalConnection,
    V4_ORDER_PRICING_COLUMNS,
    V4PricingSnapshotPlugin,
    V4PricingStagedSurcharge,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'node:path';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import {
    adminTransitionToStateDocument,
    cancelOrderDocument,
    getOrderDocument,
    getOrderListDocument,
    modifyOrderDocument,
} from './graphql/shared-definitions';
import { addItemToOrderDocument, setCustomerDocument } from './graphql/shop-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

/**
 * OSS-1818: plan B for v4. A 3.9 server with `V4PricingSnapshotPlugin` has every column of the
 * frozen v4 order pricing list, and neither `synchronize` nor the migration generator touches them.
 */
// Two orders placed on 3.9, the larger one modified (a -100 surcharge) and partly cancelled.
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

describe('V4PricingSnapshotPlugin', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
            plugins: [V4PricingSnapshotPlugin],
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
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        dataSource = server.app.get(TransactionalConnection).rawConnection;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    const tableOf = (entity: string) => dataSource.getMetadata(entity).tableName;

    async function tableColumns(tableName: string) {
        const queryRunner = dataSource.createQueryRunner();
        try {
            const table = await queryRunner.getTable(tableName);
            return table!;
        } finally {
            await queryRunner.release();
        }
    }

    it('has every listed column, nullable and without a default', async () => {
        const missing: string[] = [];
        // Loading a table is slow on MariaDB, so load each table once rather than once per column.
        const tables = new Map<string, Awaited<ReturnType<typeof tableColumns>>>();
        for (const entity of new Set(V4_ORDER_PRICING_COLUMNS.map(c => c.entity))) {
            tables.set(entity, await tableColumns(tableOf(entity)));
        }
        for (const column of V4_ORDER_PRICING_COLUMNS) {
            const table = tables.get(column.entity)!;
            const found = table.columns.find(c => c.name === column.name);
            if (!found) {
                missing.push(`${column.entity}.${column.name}`);
                continue;
            }
            expect(found.isNullable, `${column.entity}.${column.name}`).toBe(true);
            expect(found.default ?? null, `${column.entity}.${column.name}`).toBeNull();
        }
        expect(missing).toEqual([]);
    });

    it('has the unique index on the order and the pricing key', async () => {
        const table = await tableColumns(tableOf('OrderLine'));
        const orderIdColumn = dataSource
            .getMetadata('OrderLine')
            .findColumnWithPropertyPath('order')!.databaseName;
        const index = table.indices.find(
            i => [...i.columnNames].sort().join() === [orderIdColumn, 'pricingKey'].sort().join(),
        );
        expect(index?.isUnique).toBe(true);
    });

    it('has the staging table for migration surcharges, with the column types of a surcharge', async () => {
        const table = await tableColumns('v4_pricing_staged_surcharge');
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
            source: 'string',
            price: 'integer',
            priceWithTax: 'integer',
        });
    });

    it('the migration generator proposes nothing', async () => {
        const sqlInMemory = await dataSource.driver.createSchemaBuilder().log();
        expect(sqlInMemory.upQueries.map(q => q.query)).toEqual([]);
    });

    it('synchronize keeps every column', async () => {
        await dataSource.synchronize();
        for (const entity of ['Order', 'OrderLine', 'ShippingLine', 'Surcharge', 'CancellationLine']) {
            const table = await tableColumns(tableOf(entity));
            const names = table.columns.map(c => c.name);
            for (const column of V4_ORDER_PRICING_COLUMNS.filter(c => c.entity === entity)) {
                expect(names, `${entity}.${column.name}`).toContain(column.name);
            }
        }
    });

    describe('3.9 orders', () => {
        const ids = { larger: '', smaller: '' };

        async function placeOrder(email: string, items: Array<[string, number]>) {
            await shopClient.asAnonymousUser();
            for (const [productVariantId, quantity] of items) {
                await shopClient.query(addItemToOrderDocument, { productVariantId, quantity });
            }
            await shopClient.query(setCustomerDocument, {
                input: { emailAddress: email, firstName: 'Plan', lastName: 'B' },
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
            // list has a row that 3.9 wrote.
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

        // `total` is also a column name once the plugin adds the v4 columns.
        it('filters orders by the calculated totals', async () => {
            const filtered = async (filter: Record<string, { gt: number }>) =>
                (await adminClient.query(getOrderListDocument, { options: { filter } })).orders.items.map(
                    o => o.id,
                );
            expect(await filtered({ total: { gt: SMALLER.total } })).toEqual([ids.larger]);
            expect(await filtered({ totalWithTax: { gt: SMALLER.totalWithTax } })).toEqual([ids.larger]);
        });

        it('leaves every v4 column null', async () => {
            for (const entity of ['Order', 'OrderLine', 'ShippingLine', 'Surcharge', 'CancellationLine']) {
                const metadata = dataSource.getMetadata(entity);
                const listed = V4_ORDER_PRICING_COLUMNS.filter(c => c.entity === entity);
                // The entity query builder adds the discriminator condition for `CancellationLine`.
                const qb = dataSource.createQueryBuilder(metadata.target, 't').select('t.id', 'id');
                for (const [k, column] of listed.entries()) {
                    qb.addSelect(`t.${dataSource.driver.escape(column.name)}`, `c${k}`);
                }
                const rows: Array<Record<string, unknown>> = await qb.getRawMany();
                expect(rows.length, entity).toBeGreaterThan(0);
                for (const row of rows) {
                    const set = listed.filter((c, k) => row[`c${k}`] !== null).map(c => c.name);
                    expect(set, entity).toEqual([]);
                }
            }
        });

        it('stores a staged surcharge', async () => {
            const repository = dataSource.getRepository(V4PricingStagedSurcharge);
            const staged = await repository.save(
                new V4PricingStagedSurcharge({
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
    });
});
