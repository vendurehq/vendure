/* eslint-disable @typescript-eslint/no-non-null-assertion */
import {
    backfillOrderPricingSnapshot,
    IMPORTED_ORDER_DIFFERENCE,
    mergeConfig,
    Order,
    OrderLine,
    OrderPricingBackfillOptions,
    previewOrderPricingBackfill,
    ShippingLine,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { graphql as adminGraphql } from './graphql/graphql-admin';
import { adminTransitionToStateDocument, modifyOrderDocument } from './graphql/shared-definitions';
import { addItemToOrderDocument } from './graphql/shop-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

/**
 * Spike A (OSS-1605). The database side of the v4 order pricing backfill (RFC OSS-1571, 6.8) for
 * the cases the dump showed: imported orders, and stored values that break an invariant. The
 * arithmetic is covered by `v4_0_order_pricing_snapshot.spec.ts`.
 */
describe('Order pricing backfill', () => {
    const orderShippingDocument = adminGraphql(`
        query BackfillOrderShipping($id: ID!) {
            order(id: $id) {
                id
                shipping
                shippingWithTax
                totalWithTax
                shippingLines {
                    id
                    priceWithTax
                    shippingMethod {
                        id
                    }
                }
            }
        }
    `);
    const { server, shopClient, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
            customFields: { Order: [{ name: 'isLegacyOrder', type: 'boolean', defaultValue: false }] },
        }),
    );
    let connection: TransactionalConnection;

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
        connection = server.app.get(TransactionalConnection);
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function placeOrder() {
        await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 2 });
        await proceedToArrangingPayment(shopClient);
        const order: any = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
        expect(order.state).toBe('PaymentSettled');
        return loadOrder(order.id.replace('T_', ''));
    }

    function loadOrder(id: string | number) {
        return connection.rawConnection.getRepository(Order).findOneOrFail({
            where: { id },
            relations: { lines: true, shippingLines: true, surcharges: true },
        });
    }

    /** Makes the order look like a v3 order the backfill hasn't reached: no stored `total`. */
    async function clearSnapshot(id: string | number, changes: Record<string, unknown> = {}) {
        await connection.rawConnection
            .getRepository(Order)
            .update(id, { total: null as any, totalWithTax: null as any, ...changes });
    }

    async function backfill(options: OrderPricingBackfillOptions = {}) {
        const queryRunner = connection.rawConnection.createQueryRunner();
        try {
            return await backfillOrderPricingSnapshot(queryRunner, { v38RescaleRan: true, ...options });
        } finally {
            await queryRunner.release();
        }
    }

    /** A placed order as an import from another platform left it: a stored shipping, no shipping line. */
    async function importedOrder() {
        const placed = await placeOrder();
        await connection.rawConnection.getRepository(OrderLine).update(
            placed.lines.map(l => l.id as number),
            { shippingLine: null as any },
        );
        await connection.rawConnection
            .getRepository(ShippingLine)
            .delete(placed.shippingLines.map(line => line.id as number));
        await clearSnapshot(placed.id);
        await backfill();
        return placed;
    }

    it('creates a shipping line with no method for an imported order with a stored shipping and no shipping line', async () => {
        const placed = await placeOrder();
        const shippingLineIds = placed.shippingLines.map(line => line.id as number);
        expect(shippingLineIds.length).toBe(1);
        await connection.rawConnection.getRepository(OrderLine).update(
            placed.lines.map(l => l.id as number),
            { shippingLine: null as any },
        );
        await connection.rawConnection.getRepository(ShippingLine).delete(shippingLineIds);
        await clearSnapshot(placed.id);

        const result = await backfill();

        expect(result.orders).toBe(1);
        expect(result.importedOrders).toBe(1);
        expect(result.importedShippingLines).toBe(1);
        expect(result.differenceOrders).toEqual([]);
        const after = await loadOrder(placed.id);
        expect(after.shippingLines.length).toBe(1);
        const [sl] = after.shippingLines;
        expect(sl.id).not.toBe(shippingLineIds[0]);
        expect(sl.shippingMethodId).toBeNull();
        expect([sl.price, sl.priceWithTax]).toEqual([placed.shipping, placed.shippingWithTax]);
        expect(after.pricingMeta).toEqual({ source: 'v3-import' });
        expect([after.shipping, after.total, after.totalWithTax]).toEqual([
            placed.shipping,
            placed.total,
            placed.totalWithTax,
        ]);
    });

    it('marks an order imported through the option, and keeps its difference in an intent surcharge', async () => {
        const placed = await placeOrder();
        // The old platform's totals included something the lines don't show.
        await clearSnapshot(placed.id, {
            subTotal: placed.subTotal + 350,
            subTotalWithTax: placed.subTotalWithTax + 420,
            customFields: { isLegacyOrder: true },
        });

        const result = await backfill({
            isImportedOrder: order => order.customFields.isLegacyOrder === true,
        });

        expect(result.importedOrders).toBe(1);
        expect(result.importedShippingLines).toBe(0);
        expect(result.differenceSurcharges).toEqual({ rounding: 0, difference: 0, imported: 1 });
        const after = await loadOrder(placed.id);
        const [surcharge] = after.surcharges;
        expect(after.surcharges.length).toBe(1);
        const { description, source, type, price, priceWithTax } = surcharge;
        expect({ description, source, type, price, priceWithTax }).toEqual({
            description: IMPORTED_ORDER_DIFFERENCE,
            source: 'intent',
            type: 'surcharge',
            price: 350,
            priceWithTax: 420,
        });
        expect(after.pricingMeta).toEqual({ source: 'v3-import' });
        expect([after.total, after.totalWithTax]).toEqual([placed.total + 350, placed.totalWithTax + 420]);
    });

    it('lists the orders whose stored values break an invariant in the preview, and writes nothing', async () => {
        const placed = await placeOrder();
        // A negative line, which v3 stored for some orders.
        await connection.rawConnection.getRepository(OrderLine).update(placed.lines[0].id, {
            listPrice: -5000,
        });
        await clearSnapshot(placed.id);
        const queryRunner = connection.rawConnection.createQueryRunner();
        const preview = await previewOrderPricingBackfill(queryRunner, { v38RescaleRan: true }).finally(() =>
            queryRunner.release(),
        );

        expect(preview.ordersToBackfill).toBe(1);
        expect(preview.violationOrders).toEqual([
            { orderId: placed.id, violations: [expect.stringMatching(/^I7 OrderLine:/)] },
        ]);
        expect(preview.differenceOrders.map(d => [d.orderId, d.kind])).toEqual([[placed.id, 'difference']]);
        expect((await loadOrder(placed.id)).total).toBeNull();

        // The backfill writes it as it is, and counts it.
        const result = await backfill();
        expect(result.violationOrders.map(v => v.orderId)).toEqual([placed.id]);
        expect((await loadOrder(placed.id)).total).toBe(placed.total);
    });

    // Decision 2026-11-30 (step 11 draft): the shipping step keeps a line with no method.
    it('keeps the shipping and total of an imported order through modifyOrder, and the API reads it', async () => {
        const placed = await importedOrder();
        const orderId = `T_${String(placed.id)}`;
        const { order: before } = await adminClient.query(orderShippingDocument, { id: orderId });
        expect(before!.shippingLines.map(sl => sl.shippingMethod)).toEqual([null]);
        expect(before!.shipping).toBe(placed.shipping);

        await adminClient.query(adminTransitionToStateDocument, { id: orderId, state: 'Modifying' });
        const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
            input: {
                dryRun: false,
                orderId,
                updateShippingAddress: { countryCode: 'US' },
                options: { recalculateShipping: true },
            },
        });
        expect((modifyOrder as any).errorCode).toBeUndefined();
        expect((modifyOrder as any).totalWithTax).toBe(placed.totalWithTax);

        const { order: after } = await adminClient.query(orderShippingDocument, { id: orderId });
        expect(after).toEqual(before);
    });

    // Plan B: the 3.9 pre-backfill can't create a shipping line with no method.
    it('leaves imported orders for the v4 migration with skipImportedOrders', async () => {
        const placed = await placeOrder();
        await connection.rawConnection.getRepository(OrderLine).update(
            placed.lines.map(l => l.id as number),
            { shippingLine: null as any },
        );
        await connection.rawConnection
            .getRepository(ShippingLine)
            .delete(placed.shippingLines.map(line => line.id as number));
        await clearSnapshot(placed.id);

        const pre = await backfill({ skipImportedOrders: true });
        expect([pre.orders, pre.importedOrdersSkipped, pre.importedShippingLines]).toEqual([0, 1, 0]);
        expect((await loadOrder(placed.id)).total).toBeNull();

        const v4 = await backfill();
        expect([v4.importedOrders, v4.importedShippingLines]).toEqual([1, 1]);
        expect((await loadOrder(placed.id)).totalWithTax).toBe(placed.totalWithTax);
    });
});
