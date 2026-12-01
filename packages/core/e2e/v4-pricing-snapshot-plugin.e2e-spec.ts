/* eslint-disable @typescript-eslint/no-non-null-assertion */
import {
    mergeConfig,
    Order,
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
import { getOrderDocument, getOrderListDocument } from './graphql/shared-definitions';
import { addItemToOrderDocument, setCustomerDocument } from './graphql/shop-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

/**
 * OSS-1818: plan B for v4. A 3.9 server with `V4PricingSnapshotPlugin` has every column of the
 * frozen v4 order pricing list, and neither `synchronize` nor the migration generator touches them.
 */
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

    it('has the staging table for migration surcharges', async () => {
        const table = await tableColumns('v4_pricing_staged_surcharge');
        expect(table.columns.map(c => c.name).sort()).toEqual(
            [
                'createdAt',
                'description',
                'id',
                'listPrice',
                'listPriceIncludesTax',
                'orderId',
                'price',
                'priceWithTax',
                'sku',
                'source',
                'taxLines',
                'type',
                'updatedAt',
            ].sort(),
        );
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
        let orderId: string;

        beforeAll(async () => {
            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 2 });
            await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_2', quantity: 1 });
            await shopClient.query(setCustomerDocument, {
                input: { emailAddress: 'plan-b@test.com', firstName: 'Plan', lastName: 'B' },
            });
            orderId = (await proceedToArrangingPayment(shopClient)) as string;
            await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
        }, TEST_SETUP_TIMEOUT_MS);

        it('computes the totals as before', async () => {
            const { order } = await adminClient.query(getOrderDocument, { id: orderId });
            const lines = order!.lines.reduce((sum, l) => sum + l.linePriceWithTax, 0);
            expect(order!.state).toBe('PaymentSettled');
            expect(order!.subTotalWithTax).toBe(lines);
            expect(order!.totalWithTax).toBe(order!.subTotalWithTax + order!.shippingWithTax);
        });

        it('sorts and filters orders by the calculated total', async () => {
            const { orders } = await adminClient.query(getOrderListDocument, {
                options: { sort: { totalWithTax: 'DESC' }, filter: { totalWithTax: { gt: 0 } } },
            });
            expect(orders.items.map(o => o.id)).toContain(orderId);
            const { orders: byTotal } = await adminClient.query(getOrderListDocument, {
                options: { sort: { total: 'ASC' } },
            });
            const totals = byTotal.items.map(o => o.total);
            expect(totals).toEqual([...totals].sort((a, b) => a - b));
        });

        it('leaves the v4 columns null', async () => {
            const row = await dataSource
                .createQueryBuilder()
                .select(['o.v4Total AS t', 'o.v4SubTotal AS s', 'o.v4PricingStatus AS p'])
                .from(Order, 'o')
                .where('o.id = :id', { id: orderId.replace('T_', '') })
                .getRawOne();
            expect(Object.values(row).every(v => v === null)).toBe(true);
        });

        it('stores a staged surcharge', async () => {
            const repository = dataSource.getRepository(V4PricingStagedSurcharge);
            const staged = await repository.save(
                new V4PricingStagedSurcharge({
                    order: { id: orderId.replace('T_', '') },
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
