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
import {
    adminTransitionToStateDocument,
    cancelOrderDocument,
    createPromotionDocument,
    modifyOrderDocument,
    updateProductVariantsDocument,
} from './graphql/shared-definitions';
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
    // A layer that adds its own `rounding` surcharge, or (a bug) changes an intent surcharge's price.
    let addPricingSurcharge = false;
    let changeIntentSurchargePrice = false;
    const priceOrder = strategy.priceOrder.bind(strategy);
    strategy.priceOrder = async (requestContext, input) => {
        priceOrderCalls++;
        const result = await priceOrder(requestContext, input);
        if (addPricingSurcharge) {
            result.surcharges.push({
                type: 'rounding',
                description: 'rounding',
                sku: 'DIFF',
                price: 1,
                priceWithTax: 1,
                taxLines: [],
            });
        }
        if (changeIntentSurchargePrice) {
            for (const surcharge of result.surcharges) {
                surcharge.price += 1;
                surcharge.priceWithTax += 1;
            }
        }
        return result;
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

    async function toModifying(orderId: string) {
        const { transitionOrderToState } = await adminClient.query(adminTransitionToStateDocument, {
            id: orderId,
            state: 'Modifying',
        });
        expect((transitionOrderToState as any).state).toBe('Modifying');
    }

    async function paymentId(orderId: string) {
        const payments = await connection.rawConnection
            .getRepository('Payment')
            .find({ where: { order: { id: orderId.replace('T_', '') } } });
        return `T_${String((payments[0] as any).id)}`;
    }

    describe('I7 with a business reason (decision 2026-11-30)', () => {
        // A voucher booked as a negative surcharge (#5926, #314) that is larger than the order. The
        // operation that adds the part returns an ErrorResult. The Order is priced before the
        // surcharge is saved, so nothing is stored, with or without a transaction.
        it('addSurchargeToOrder refuses a surcharge that makes the total negative, outside a transaction', async () => {
            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_2',
                quantity: 1,
            });
            const orderId = String((addItemToOrder as any).id).replace('T_', '');
            const before = await loadOrder(orderId);
            const orderService = server.app.get(OrderService);
            const result: any = await orderService.addSurchargeToOrder(ctx, orderId, {
                description: 'voucher',
                listPrice: -(before.totalWithTax + 100),
                listPriceIncludesTax: true,
                sku: 'VOUCHER',
            });
            expect(result.errorCode).toBe('ORDER_TOTAL_WOULD_BE_NEGATIVE_ERROR');
            expect(result.totalWithTax).toBe(-100);
            const after = await loadOrder(orderId);
            expect(snapshotOf(after)).toEqual(snapshotOf(before));
        });

        it('modifyOrder refuses a surcharge that makes the total negative, and stores nothing', async () => {
            const placed = await placeOrder([{ variantId: 'T_2', quantity: 1 }]);
            await toModifying(placed.id);
            const before = await loadOrder(placed.id);
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: placed.id,
                    surcharges: [
                        {
                            description: 'voucher',
                            sku: 'VOUCHER',
                            price: -(before.totalWithTax + 100),
                            priceIncludesTax: true,
                        },
                    ],
                    refunds: [{ paymentId: await paymentId(placed.id) }],
                },
            });
            expect((modifyOrder as any).errorCode).toBe('ORDER_TOTAL_WOULD_BE_NEGATIVE_ERROR');
            const after = await loadOrder(placed.id);
            expect(after.surcharges.length).toBe(before.surcharges.length);
            expect(after.totalWithTax).toBe(before.totalWithTax);
        });
    });

    describe('Surcharge.source (decision 2026-11-30)', () => {
        it("replaces the strategy's own surcharges on every run and keeps the intent ones", async () => {
            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_2',
                quantity: 1,
            });
            const orderId = String((addItemToOrder as any).id).replace('T_', '');
            const orderService = server.app.get(OrderService);
            await orderService.addSurchargeToOrder(ctx, orderId, {
                description: 'gift wrap',
                listPrice: 500,
                listPriceIncludesTax: false,
                sku: 'WRAP',
            });
            const reprice = async () => {
                const order = (await orderService.findOne(ctx, orderId, [
                    'lines',
                    'lines.productVariant',
                    'lines.productVariant.taxCategory',
                    'shippingLines',
                    'surcharges',
                    'promotions',
                    'customer',
                ]))!;
                await orderService.applyPriceAdjustments(ctx, order);
                return loadOrder(orderId);
            };
            try {
                addPricingSurcharge = true;
                await reprice();
                const twice = await reprice();
                const bySource = (o: Order, source: string) => o.surcharges.filter(x => x.source === source);
                expect(bySource(twice, 'intent').map(x => [x.sku, x.price])).toEqual([['WRAP', 500]]);
                expect(bySource(twice, 'pricing').map(x => [x.sku, x.type, x.price])).toEqual([
                    ['DIFF', 'rounding', 1],
                ]);
                expect(twice.surchargeTotal).toBe(501);
                expect(twice.total).toBe(twice.subTotal + 501 + twice.shipping);

                addPricingSurcharge = false;
                const without = await reprice();
                expect(without.surcharges.map(x => x.sku)).toEqual(['WRAP']);
                expect(without.surchargeTotal).toBe(500);
            } finally {
                addPricingSurcharge = false;
            }
        });

        it('refuses a strategy that changes the price of an intent surcharge', async () => {
            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_2',
                quantity: 1,
            });
            const orderId = String((addItemToOrder as any).id).replace('T_', '');
            const orderService = server.app.get(OrderService);
            const before = await loadOrder(orderId);
            try {
                changeIntentSurchargePrice = true;
                const error = await orderService
                    .addSurchargeToOrder(ctx, orderId, {
                        description: 'gift wrap',
                        listPrice: 500,
                        listPriceIncludesTax: false,
                        sku: 'WRAP',
                    })
                    .then(
                        () => undefined,
                        (e: any) => e,
                    );
                expect(error?.message).toMatch(/intent-surcharge/);
            } finally {
                changeIntentSurchargePrice = false;
            }
            expect(snapshotOf(await loadOrder(orderId))).toEqual(snapshotOf(before));
        });
    });

    describe('modifications that lower a quantity (RFC 6.4, decision 2026-11-30)', () => {
        it("keep the reduced line's values from the cancellation's cumulative rounding", async () => {
            // 1.02 at 20%: 2 units pay 0.41 tax. The cancellation of 1 unit keeps 0.21 for the
            // remaining unit (cumulative rounding), where pricing 1 unit again gives 0.20.
            await adminClient.query(updateProductVariantsDocument, { input: [{ id: 'T_7', price: 102 }] });
            const placed = await placeOrder([{ variantId: 'T_7', quantity: 2 }]);
            const variantLine = (o: Order) => o.lines.find(l => String(l.productVariantId) === '7')!;
            const paid = variantLine(await loadOrder(placed.id));
            await toModifying(placed.id);
            priceOrderCalls = 0;
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: placed.id,
                    adjustOrderLines: [{ orderLineId: `T_${String(paid.id)}`, quantity: 1 }],
                    refunds: [{ paymentId: await paymentId(placed.id) }],
                },
            });
            expect((modifyOrder as any).errorCode).toBeUndefined();
            expect(priceOrderCalls).toBe(1);

            const line = variantLine(await loadOrder(placed.id));
            const rows = await cancellationLines(paid.id);
            expect(rows.map(r => r.quantity)).toEqual([paid.quantity - 1]);
            const [row] = rows;
            expect(line.quantity).toBe(1);
            expect(line.linePrice).toBe(paid.linePrice - row.linePrice);
            expect(line.linePriceWithTax).toBe(paid.linePriceWithTax - row.linePriceWithTax);
            expect(line.proratedLinePrice).toBe(paid.proratedLinePrice - row.price);
            expect(line.proratedLinePriceWithTax).toBe(paid.proratedLinePriceWithTax - row.priceWithTax);
            expect(line.taxLines[0].amount).toBe(paid.taxLines[0].amount! - row.taxLines[0].amount);
            expect(line.taxLines[0].amount).toBe(21);
        });
    });
});
