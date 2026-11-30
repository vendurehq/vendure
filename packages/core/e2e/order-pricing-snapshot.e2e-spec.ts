/* eslint-disable @typescript-eslint/no-non-null-assertion */
import {
    DefaultOrderPricingStrategy,
    mergeConfig,
    Order,
    orderFixedDiscount,
    OrderService,
    RequestContext,
    RequestContextService,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { graphql as adminGraphql } from './graphql/graphql-admin';
import { cancelOrderDocument, createPromotionDocument } from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    adjustItemQuantityDocument,
    applyCouponCodeDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
} from './graphql/shop-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

const cancelOrderWithErrorDocument = adminGraphql(`
    mutation CancelOrderWithError($input: CancelOrderInput!) {
        cancelOrder(input: $input) {
            ... on Order {
                id
                state
            }
            ... on CancellationWouldIncreaseTotalError {
                errorCode
                part
                before
                after
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

/**
 * Spike A (OSS-1605). RFC OSS-1571 6.4: core prices a cancellation from the stored snapshot,
 * without a pricing run. And the "Done when" tests of OSS-1605: pricing an unchanged cart again
 * gives the same snapshot, and concurrent cart mutations leave a consistent snapshot.
 */
describe('Order pricing snapshot', () => {
    const strategy = new DefaultOrderPricingStrategy();
    let priceOrderCalls = 0;
    const priceOrder = strategy.priceOrder.bind(strategy);
    strategy.priceOrder = (requestContext, input) => {
        priceOrderCalls++;
        return priceOrder(requestContext, input);
    };
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
            orderOptions: { orderPricingStrategy: strategy },
        }),
    );
    let connection: TransactionalConnection;
    let ctx: RequestContext;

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
        connection = server.app.get(TransactionalConnection);
        ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        // 1.00 off: shared over 3 units it doesn't divide evenly.
        await adminClient.query(createPromotionDocument, {
            input: {
                enabled: true,
                couponCode: 'ONE_OFF',
                conditions: [],
                actions: [{ code: orderFixedDiscount.code, arguments: [{ name: 'discount', value: '100' }] }],
                translations: [{ languageCode: 'en' as any, name: '1.00 off' }],
            },
        });
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function loadOrder(id: string) {
        return connection.rawConnection.getRepository(Order).findOneOrFail({
            where: { id: id.replace('T_', '') },
            relations: { lines: true, shippingLines: true, surcharges: true },
        });
    }

    async function cancellationLines(orderLineId: string | number) {
        return connection.rawConnection
            .getRepository('CancellationLine')
            .find({ where: { orderLineId }, order: { id: 'ASC' } }) as Promise<any[]>;
    }

    /** The stored snapshot of an Order, without timestamps. */
    function snapshotOf(order: Order) {
        const byId = (a: { id: any }, b: { id: any }) => Number(a.id) - Number(b.id);
        const strip = ({ createdAt, updatedAt, pricingUpdatedAt, order: o, ...rest }: any) => rest;
        return JSON.parse(
            JSON.stringify({
                ...strip(order),
                lines: [...order.lines].sort(byId).map(strip),
                shippingLines: [...order.shippingLines].sort(byId).map(strip),
                surcharges: [...order.surcharges].sort(byId).map(strip),
            }),
        );
    }

    async function placeOrder(lines: Array<{ variantId: string; quantity: number }>, couponCode?: string) {
        await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
        for (const line of lines) {
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: line.variantId,
                quantity: line.quantity,
            });
        }
        if (couponCode) {
            await shopClient.query(applyCouponCodeDocument, { couponCode });
        }
        await proceedToArrangingPayment(shopClient);
        const order: any = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
        expect(order.state).toBe('PaymentSettled');
        return order as { id: string; lines: Array<{ id: string }> };
    }

    describe('cancellations (RFC 6.4)', () => {
        it('cancels units one at a time without a pricing run, and the cancellations add up to what was paid', async () => {
            const placed = await placeOrder([{ variantId: 'T_1', quantity: 3 }], 'ONE_OFF');
            const paid = await loadOrder(placed.id);
            const paidLine = paid.lines[0];
            expect(paidLine.adjustments.some(a => a.adjustmentSource.startsWith('PROMOTION'))).toBe(true);

            priceOrderCalls = 0;
            for (let i = 0; i < 3; i++) {
                const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                    input: { orderId: placed.id, lines: [{ orderLineId: placed.lines[0].id, quantity: 1 }] },
                });
                expect((cancelOrder as any).id).toBe(placed.id);
            }
            expect(priceOrderCalls).toBe(0);

            const rows = await cancellationLines(paidLine.id);
            expect(rows.map(r => r.quantity)).toEqual([1, 1, 1]);
            const sum = (pick: (r: any) => number) => rows.reduce((t, r) => t + pick(r), 0);
            expect(sum(r => r.priceWithTax)).toBe(paidLine.proratedLinePriceWithTax);
            expect(sum(r => r.price)).toBe(paidLine.proratedLinePrice);
            expect(sum(r => r.linePriceWithTax)).toBe(paidLine.linePriceWithTax);
            expect(sum(r => r.taxLines[0].amount)).toBe(paidLine.taxLines[0].amount);
            const share = paidLine.adjustments.find(a => a.adjustmentSource.startsWith('PROMOTION'))!;
            expect(sum(r => r.adjustments[0].amount)).toBe(share.amount);
            expect(sum(r => r.adjustments[0].amountWithTax)).toBe((share as any).amountWithTax);

            const cancelled = await loadOrder(placed.id);
            expect(cancelled.lines[0].quantity).toBe(0);
            expect(cancelled.lines[0].proratedLinePriceWithTax).toBe(0);
            expect(cancelled.subTotalWithTax).toBe(0);
            expect(cancelled.totalWithTax).toBe(cancelled.shippingWithTax);
        });

        it('cancels shipping with a discount that takes it to 0', async () => {
            const placed = await placeOrder([{ variantId: 'T_2', quantity: 1 }]);
            const before = await loadOrder(placed.id);
            expect(before.shippingWithTax).toBeGreaterThan(0);

            const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                input: {
                    orderId: placed.id,
                    lines: [{ orderLineId: placed.lines[0].id, quantity: 1 }],
                    cancelShipping: true,
                },
            });
            expect((cancelOrder as any).state).toBe('Cancelled');

            const after = await loadOrder(placed.id);
            expect(after.shipping).toBe(0);
            expect(after.shippingWithTax).toBe(0);
            expect(after.totalWithTax).toBe(0);
            const shippingLine = after.shippingLines[0];
            expect(shippingLine.priceWithTax).toBe(before.shippingLines[0].priceWithTax);
            expect(shippingLine.adjustments.at(-1)).toMatchObject({
                adjustmentSource: 'CANCEL_ORDER',
                amountWithTax: -before.shippingLines[0].discountedPriceWithTax,
            });
            expect(shippingLine.taxLines.every((t: any) => t.amount === 0)).toBe(true);
        });

        it("refuses a strategy's cancellation that would raise a line's value, and stores nothing", async () => {
            const placed = await placeOrder([
                { variantId: 'T_3', quantity: 2 },
                { variantId: 'T_4', quantity: 1 },
            ]);
            const before = await loadOrder(placed.id);
            const raised = before.lines.find(l => String(l.id) === placed.lines[1].id.replace('T_', ''))!;
            (strategy as any).priceCancellation = (_ctx: any, _order: any, _lines: any, previous: any) =>
                Promise.resolve({
                    ...previous,
                    // Cancels the whole of the first line, and re-quotes the other one a cent higher.
                    lines: previous.lines.map((l: any) =>
                        String(l.orderLineId) === String(raised.id)
                            ? { ...l, linePrice: l.linePrice + 1, linePriceWithTax: l.linePriceWithTax + 1 }
                            : {
                                  ...l,
                                  linePrice: 0,
                                  linePriceWithTax: 0,
                                  adjustments: [],
                                  taxLines: l.taxLines.map((t: any) => ({ ...t, amount: 0 })),
                              },
                    ),
                });
            try {
                const { cancelOrder } = await adminClient.query(cancelOrderWithErrorDocument, {
                    input: { orderId: placed.id, lines: [{ orderLineId: placed.lines[0].id, quantity: 2 }] },
                });
                expect(cancelOrder).toMatchObject({
                    errorCode: 'CANCELLATION_WOULD_INCREASE_TOTAL_ERROR',
                    part: `OrderLine:${String(raised.id)}`,
                    before: raised.proratedLinePriceWithTax,
                    after: raised.proratedLinePriceWithTax + 1,
                });
            } finally {
                delete (strategy as any).priceCancellation;
            }
            const after = await loadOrder(placed.id);
            expect(snapshotOf(after)).toEqual(snapshotOf(before));
            expect(await cancellationLines(before.lines[0].id)).toEqual([]);
        });
    });

    describe('stability (OSS-1605, "Done when")', () => {
        let cartId: string;

        it('prices an unchanged cart six times to the same snapshot', async () => {
            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 3 });
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_5',
                quantity: 2,
            });
            await shopClient.query(applyCouponCodeDocument, { couponCode: 'ONE_OFF' });
            await shopClient.query(setShippingAddressDocument, {
                input: { streetLine1: '12 the street', countryCode: 'US' },
            });
            await shopClient.query(setShippingMethodDocument, { id: ['T_1'] });
            const orderId = (addItemToOrder as any).id as string;
            cartId = orderId;
            const orderService = server.app.get(OrderService);

            const snapshots = [];
            for (let i = 0; i < 6; i++) {
                const order = (await orderService.findOne(ctx, orderId.replace('T_', ''), [
                    'lines',
                    'lines.productVariant',
                    'lines.productVariant.taxCategory',
                    'shippingLines',
                    'surcharges',
                    'promotions',
                    'customer',
                ]))!;
                await orderService.applyPriceAdjustments(ctx, order);
                snapshots.push(snapshotOf(await loadOrder(orderId)));
            }
            for (const snapshot of snapshots.slice(1)) {
                expect(snapshot).toEqual(snapshots[0]);
            }
            expect(snapshots[0].pricingStatus).toBe('final');
            expect(snapshots[0].lines[0].adjustments.length).toBeGreaterThan(0);
        });

        it('leaves a consistent snapshot after two concurrent cart mutations', async () => {
            // The cart of the previous test: T_1 x 3 and T_5 x 2, with the coupon and shipping.
            const orderId = cartId;
            const cart = await loadOrder(orderId);
            const t1Line = cart.lines.find(l => l.quantity === 3)!;

            await Promise.all([
                shopClient.query(addItemToOrderDocument, { productVariantId: 'T_3', quantity: 2 }),
                shopClient.query(adjustItemQuantityDocument, { orderLineId: `T_${t1Line.id}`, quantity: 4 }),
            ]);

            const stored = await loadOrder(orderId);
            expect(stored.lines.map(l => l.quantity).sort()).toEqual([2, 2, 4]);
            const sum = (values: number[]) => values.reduce((t, v) => t + v, 0);
            expect(stored.subTotalWithTax).toBe(sum(stored.lines.map(l => l.proratedLinePriceWithTax)));
            expect(stored.subTotal).toBe(sum(stored.lines.map(l => l.proratedLinePrice)));
            expect(stored.totalWithTax).toBe(
                stored.subTotalWithTax + stored.surchargeTotalWithTax + stored.shippingWithTax,
            );
            const discount = sum(
                stored.lines.flatMap(l =>
                    l.adjustments.filter(a => a.adjustmentSource.startsWith('PROMOTION')).map(a => a.amount),
                ),
            );
            expect(discount).toBe(-100);

            // A fresh pricing run of the stored intent gives the stored snapshot: no write changed
            // a part without pricing.
            const orderService = server.app.get(OrderService);
            const order = (await orderService.findOne(ctx, orderId.replace('T_', ''), [
                'lines',
                'lines.productVariant',
                'lines.productVariant.taxCategory',
                'shippingLines',
                'surcharges',
                'promotions',
                'customer',
            ]))!;
            await orderService.applyPriceAdjustments(ctx, order);
            expect(snapshotOf(await loadOrder(orderId))).toEqual(snapshotOf(stored));
        });
    });

    describe('I7 with a business reason (RFC 9b)', () => {
        // A voucher booked as a negative surcharge (#5926, #314) that is larger than the order.
        // Spike A records today's behaviour: the invariant throws and nothing is stored.
        it('refuses a negative surcharge that makes the total negative, and stores nothing', async () => {
            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_2',
                quantity: 1,
            });
            const orderId = String((addItemToOrder as any).id).replace('T_', '');
            const before = await loadOrder(orderId);
            const orderService = server.app.get(OrderService);
            // In a transaction, as an API request runs. Outside one, the surcharge row written before
            // the pricing run stays, and the stored totals no longer match the parts.
            const error = await connection
                .withTransaction(ctx, tx =>
                    orderService.addSurchargeToOrder(tx, orderId, {
                        description: 'voucher',
                        listPrice: -(before.totalWithTax + 100),
                        listPriceIncludesTax: true,
                        sku: 'VOUCHER',
                    }),
                )
                .then(
                    () => undefined,
                    (e: any) => e,
                );
            expect(error?.message).toMatch(/I7 Order: totalWithTax is negative/);
            const after = await loadOrder(orderId);
            expect(after.totalWithTax).toBe(before.totalWithTax);
            expect(after.surcharges.length).toBe(before.surcharges.length);
        });
    });
});
