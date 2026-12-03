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
import { graphql } from './graphql/graphql-shop';
import {
    adminTransitionToStateDocument,
    cancelOrderDocument,
    createPromotionDocument,
    modifyOrderDocument,
    updateTaxRateDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    adjustItemQuantityDocument,
    applyCouponCodeDocument,
    removeAllOrderLinesDocument,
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
                orderLineId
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

const previewRefundLineTotalDocument = adminGraphql(`
    query PreviewRefundLineTotal($orderId: ID!, $lines: [OrderLineInput!]!) {
        previewRefundLineTotal(orderId: $orderId, lines: $lines)
    }
`);

const orderTaxAmountsDocument = adminGraphql(`
    query OrderTaxAmounts($id: ID!) {
        order(id: $id) {
            id
            lines {
                proratedLinePrice
                proratedLinePriceWithTax
                taxLines {
                    amount
                }
            }
            shippingLines {
                discountedPrice
                discountedPriceWithTax
                taxLines {
                    amount
                }
            }
            surcharges {
                price
                priceWithTax
                taxLines {
                    amount
                }
            }
        }
    }
`);

const activeOrderTaxAmountsDocument = graphql(`
    query ActiveOrderTaxAmounts {
        activeOrder {
            id
            lines {
                proratedLinePrice
                proratedLinePriceWithTax
                taxLines {
                    amount
                }
            }
            shippingLines {
                discountedPrice
                discountedPriceWithTax
                taxLines {
                    amount
                }
            }
            surcharges {
                price
                priceWithTax
                taxLines {
                    amount
                }
            }
        }
    }
`);

/**
 * The stored price snapshot of an Order: pricing an unchanged cart again gives the same snapshot,
 * and concurrent cart mutations leave a consistent snapshot.
 */
describe('Order pricing snapshot', () => {
    // Counts the pricing runs: a cancellation is priced from the stored snapshot, without one
    const strategy = new DefaultOrderPricingStrategy();
    let priceOrderCalls = 0;
    // When set, the strategy adds a handling fee of this price as its own part on every run
    let handlingFee: number | undefined;
    const priceOrder = strategy.priceOrder.bind(strategy);
    let lastPriceOrderInput: { keptLines?: any[]; changedLineIds: any[] } | undefined;
    strategy.priceOrder = async (requestContext, input) => {
        priceOrderCalls++;
        lastPriceOrderInput = { keptLines: input.keptLines as any[], changedLineIds: input.changedLineIds };
        const result = await priceOrder(requestContext, input);
        if (handlingFee != null) {
            result.surcharges.push({
                type: 'fee',
                description: 'Handling',
                sku: 'HANDLING',
                price: handlingFee,
                priceWithTax: handlingFee,
                taxLines: [],
            });
        }
        return result;
    };
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
            orderOptions: { orderPricingStrategy: strategy },
            customFields: { OrderLine: [{ name: 'giftNote', type: 'string' }] },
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
            // Postgres returns the lines in no particular order
            order: { lines: { id: 'ASC' } },
        });
    }

    async function cancellationLines(orderLineId: string | number) {
        return connection.rawConnection
            .getRepository('CancellationLine')
            .find({ where: { orderLineId }, order: { id: 'ASC' } }) as Promise<any[]>;
    }

    async function stockMovementCount(orderLineIds: Array<string | number>) {
        let count = 0;
        for (const orderLineId of orderLineIds) {
            count += await connection.rawConnection
                .getRepository('StockMovement')
                .count({ where: { orderLine: { id: orderLineId } } });
        }
        return count;
    }

    /** What a refused modification must leave as it was: stock, allocations and movements. */
    async function stockState(orderLineIds: Array<string | number>) {
        const levels = await connection.rawConnection
            .getRepository('StockLevel')
            .find({ order: { id: 'ASC' } });
        return {
            levels: levels.map((l: any) => [l.productVariantId, l.stockOnHand, l.stockAllocated]),
            movements: await stockMovementCount(orderLineIds),
        };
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

    // OSS-1820
    describe('cancellations', () => {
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
            expect(sum(r => r.linePrice)).toBe(paidLine.linePrice);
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
            // A fully cancelled line keeps its adjustments, the record of the discount that applied
            // to its last units, which the last cancellation recorded
            expect(cancelled.lines[0].adjustments[0]).toMatchObject({
                adjustmentSource: share.adjustmentSource,
                amount: rows[2].adjustments[0].amount,
            });
            expect(cancelled.state).toBe('Cancelled');

            // The refund preview of the cancelled units reads what the cancellations recorded
            const { previewRefundLineTotal } = await adminClient.query(previewRefundLineTotalDocument, {
                orderId: placed.id,
                lines: [{ orderLineId: placed.lines[0].id, quantity: 2 }],
            });
            expect(previewRefundLineTotal).toBe(rows[0].priceWithTax + rows[1].priceWithTax);
        });

        it('cancels shipping with a discount that takes it to 0', async () => {
            const placed = await placeOrder([{ variantId: 'T_2', quantity: 1 }]);
            const before = await loadOrder(placed.id);
            expect(before.shippingWithTax).toBeGreaterThan(0);

            priceOrderCalls = 0;
            const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                input: {
                    orderId: placed.id,
                    lines: [{ orderLineId: placed.lines[0].id, quantity: 1 }],
                    cancelShipping: true,
                },
            });
            expect((cancelOrder as any).state).toBe('Cancelled');
            expect(priceOrderCalls).toBe(0);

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
            const movementsBefore = await stockMovementCount(before.lines.map(l => l.id));
            (strategy as any).priceCancellation = (_ctx: any, _order: any, _lines: any, previous: any) =>
                Promise.resolve({
                    ...previous,
                    // Cancels the whole of the first line, and prices the other one a cent higher
                    lines: previous.lines.map((l: any) =>
                        String(l.orderLineId) === String(raised.id)
                            ? { ...l, linePrice: l.linePrice + 1, linePriceWithTax: l.linePriceWithTax + 1 }
                            : {
                                  ...l,
                                  linePrice: 0,
                                  linePriceWithTax: 0,
                                  adjustments: [],
                                  taxLines: l.taxLines.map((t: any) => ({ ...t, amount: 0, taxBase: 0 })),
                              },
                    ),
                });
            try {
                const { cancelOrder } = await adminClient.query(cancelOrderWithErrorDocument, {
                    input: { orderId: placed.id, lines: [{ orderLineId: placed.lines[0].id, quantity: 2 }] },
                });
                expect(cancelOrder).toMatchObject({
                    errorCode: 'CANCELLATION_WOULD_INCREASE_TOTAL_ERROR',
                    orderLineId: placed.lines[1].id,
                    before: raised.proratedLinePriceWithTax,
                    after: raised.proratedLinePriceWithTax + 1,
                });
            } finally {
                delete (strategy as any).priceCancellation;
            }
            const after = await loadOrder(placed.id);
            expect(snapshotOf(after)).toEqual(snapshotOf(before));
            expect(await cancellationLines(before.lines[0].id)).toEqual([]);
            expect(await stockMovementCount(before.lines.map(l => l.id))).toBe(movementsBefore);
        });

        it("calls the strategy's priceCancellation once per cancelOrder", async () => {
            const placed = await placeOrder([
                { variantId: 'T_3', quantity: 2 },
                { variantId: 'T_4', quantity: 1 },
            ]);
            const paidLines = [...(await loadOrder(placed.id)).lines].sort((a, b) => +a.id - +b.id);
            let calls = 0;
            (strategy as any).priceCancellation = (_ctx: any, _order: any, _lines: any, previous: any) => {
                calls++;
                return Promise.resolve({
                    ...previous,
                    lines: previous.lines.map((l: any) => ({
                        ...l,
                        linePrice: 0,
                        linePriceWithTax: 0,
                        adjustments: l.adjustments.map((a: any) => ({ ...a, amount: 0, amountWithTax: 0 })),
                        taxLines: l.taxLines.map((t: any) => ({ ...t, amount: 0, taxBase: 0 })),
                    })),
                });
            };
            priceOrderCalls = 0;
            try {
                // Cancels every line: the Cancelled transition is checked first, on a copy
                const { cancelOrder } = await adminClient.query(cancelOrderWithErrorDocument, {
                    input: { orderId: placed.id },
                });
                expect(cancelOrder).toMatchObject({ state: 'Cancelled' });
            } finally {
                delete (strategy as any).priceCancellation;
            }
            expect(calls).toBe(1);
            expect(priceOrderCalls).toBe(0);
            const after = await loadOrder(placed.id);
            expect(after.subTotalWithTax).toBe(0);
            for (const paidLine of paidLines) {
                const rows = await cancellationLines(paidLine.id);
                expect(rows).toHaveLength(1);
                expect(rows[0].priceWithTax).toBe(paidLine.proratedLinePriceWithTax);
            }
        });

        it("lets a strategy's priceCancellation cancel the shipping, with the same relations as a full cancellation", async () => {
            const placed = await placeOrder([{ variantId: 'T_2', quantity: 2 }]);
            const before = await loadOrder(placed.id);
            const received: any[] = [];
            (strategy as any).priceCancellation = (
                _ctx: any,
                order: any,
                cancellation: any,
                previous: any,
            ) => {
                received.push({
                    cancellation,
                    sku: order.lines[0].productVariant?.sku,
                    customerId: order.customer?.id,
                    shippingMethodCode: order.shippingLines[0].shippingMethod?.code,
                });
                return Promise.resolve({
                    ...previous,
                    lines: previous.lines.map((l: any) => ({
                        ...l,
                        linePrice: l.linePrice / 2,
                        linePriceWithTax: l.linePriceWithTax / 2,
                        adjustments: [],
                        taxLines: l.taxLines.map((t: any) => ({ ...t, amount: t.amount / 2 })),
                    })),
                    shippingLines: cancellation.cancelShipping
                        ? previous.shippingLines.map((sl: any) => ({
                              ...sl,
                              discounts: [
                                  {
                                      adjustmentSource: 'ERP_CREDIT',
                                      type: 'OTHER',
                                      description: 'shipping credit',
                                      amount: -sl.price,
                                      amountWithTax: -sl.priceWithTax,
                                  },
                              ],
                              taxLines: sl.taxLines.map((t: any) => ({ ...t, amount: 0 })),
                          }))
                        : previous.shippingLines,
                });
            };
            try {
                const { cancelOrder } = await adminClient.query(cancelOrderWithErrorDocument, {
                    input: {
                        orderId: placed.id,
                        lines: [{ orderLineId: placed.lines[0].id, quantity: 1 }],
                        cancelShipping: true,
                    },
                });
                expect(cancelOrder).toMatchObject({ id: placed.id });
            } finally {
                delete (strategy as any).priceCancellation;
            }
            expect(received).toHaveLength(1);
            expect(received[0].cancellation).toEqual({
                lines: [{ orderLineId: before.lines[0].id, quantity: 1 }],
                cancelShipping: true,
            });
            expect(received[0].sku).toBeDefined();
            expect(received[0].customerId).toBeDefined();
            expect(received[0].shippingMethodCode).toBeDefined();
            const after = await loadOrder(placed.id);
            expect(after.shippingWithTax).toBe(0);
            expect(after.shippingLines[0].adjustments.at(-1)).toMatchObject({
                adjustmentSource: 'ERP_CREDIT',
            });
            expect(after.totalWithTax).toBe(before.lines[0].proratedLinePriceWithTax / 2);
        });

        it('values a cancellation after modifyOrder repriced the line from the line as it is stored', async () => {
            const placed = await placeOrder([{ variantId: 'T_1', quantity: 3 }]);
            const orderLineId = placed.lines[0].id;
            await adminClient.query(cancelOrderDocument, {
                input: { orderId: placed.id, lines: [{ orderLineId, quantity: 1 }] },
            });
            // Applies a coupon to the remaining 2 units, which reprices the line
            const payment: any = await connection.rawConnection
                .getRepository('Payment')
                .findOneOrFail({ where: { order: { id: placed.id.replace('T_', '') } } });
            await adminClient.query(adminTransitionToStateDocument, { id: placed.id, state: 'Modifying' });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: placed.id,
                    refund: { paymentId: `T_${String(payment.id)}` },
                    couponCodes: ['ONE_OFF'],
                    options: { freezePromotions: false },
                },
            });
            expect(modifyOrder).toMatchObject({ id: placed.id });
            const { transitionOrderToState } = await adminClient.query(adminTransitionToStateDocument, {
                id: placed.id,
                state: 'PaymentSettled',
            });
            expect(transitionOrderToState).toMatchObject({ state: 'PaymentSettled' });
            const repricedLine = (await loadOrder(placed.id)).lines[0];
            expect(repricedLine.adjustments.some(a => a.adjustmentSource.startsWith('PROMOTION'))).toBe(true);
            const repriced = repricedLine.proratedLinePriceWithTax;

            priceOrderCalls = 0;
            for (let i = 0; i < 2; i++) {
                const { cancelOrder } = await adminClient.query(cancelOrderWithErrorDocument, {
                    input: { orderId: placed.id, lines: [{ orderLineId, quantity: 1 }] },
                });
                expect(cancelOrder).toMatchObject({ id: placed.id });
            }
            expect(priceOrderCalls).toBe(0);
            const rows = await cancellationLines(repricedLine.id);
            expect(rows.map(r => r.quantity)).toEqual([1, 1, 1]);
            // The units cancelled after the repricing add up to the repriced line
            expect(rows[1].priceWithTax).toBe(repriced - Math.round(repriced / 2));
            expect(rows[1].priceWithTax + rows[2].priceWithTax).toBe(repriced);
            expect((await loadOrder(placed.id)).lines[0].proratedLinePriceWithTax).toBe(0);
        });

        it('values the lowered line of a modifyOrder that also adds a line from the Order as stored', async () => {
            const placed = await placeOrder([{ variantId: 'T_1', quantity: 3 }]);
            const paidLine = (await loadOrder(placed.id)).lines[0];
            await adminClient.query(adminTransitionToStateDocument, { id: placed.id, state: 'Modifying' });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: placed.id,
                    addItems: [{ productVariantId: 'T_4', quantity: 1 }],
                    adjustOrderLines: [{ orderLineId: placed.lines[0].id, quantity: 2 }],
                },
            });
            expect(modifyOrder).toMatchObject({ id: placed.id });
            const rows = await cancellationLines(paidLine.id);
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({
                quantity: 1,
                priceWithTax:
                    paidLine.proratedLinePriceWithTax -
                    Math.round((paidLine.proratedLinePriceWithTax * 2) / 3),
            });
            const after = await loadOrder(placed.id);
            expect(after.lines).toHaveLength(2);
            await adminClient.query(adminTransitionToStateDocument, {
                id: placed.id,
                state: 'PaymentSettled',
            });
        });

        it("gives a strategy's priceCancellation the Order as stored when a modifyOrder also adds a line", async () => {
            const placed = await placeOrder([{ variantId: 'T_1', quantity: 3 }]);
            await adminClient.query(adminTransitionToStateDocument, { id: placed.id, state: 'Modifying' });
            const received: any[] = [];
            (strategy as any).priceCancellation = (
                _ctx: any,
                order: any,
                cancellation: any,
                previous: any,
            ) => {
                received.push({
                    lines: order.lines.map((l: any) => l.quantity),
                    cancelled: cancellation.lines.map((c: any) => [String(c.orderLineId), c.quantity]),
                    cancelShipping: cancellation.cancelShipping,
                });
                return Promise.resolve({
                    ...previous,
                    lines: previous.lines.map((l: any) => ({
                        ...l,
                        linePrice: Math.round((l.linePrice * 2) / 3),
                        linePriceWithTax:
                            Math.round((l.linePrice * 2) / 3) +
                            Math.round(((l.linePriceWithTax - l.linePrice) * 2) / 3),
                        adjustments: [],
                        taxLines: l.taxLines.map((t: any) => ({
                            ...t,
                            amount: Math.round(((l.linePriceWithTax - l.linePrice) * 2) / 3),
                        })),
                    })),
                });
            };
            try {
                const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                    input: {
                        dryRun: false,
                        orderId: placed.id,
                        addItems: [{ productVariantId: 'T_4', quantity: 1 }],
                        adjustOrderLines: [{ orderLineId: placed.lines[0].id, quantity: 2 }],
                    },
                });
                expect(modifyOrder).toMatchObject({ id: placed.id });
            } finally {
                delete (strategy as any).priceCancellation;
            }
            // Priced once, before the line was added
            expect(received).toEqual([
                {
                    lines: [3],
                    cancelled: [[placed.lines[0].id.replace('T_', ''), 1]],
                    cancelShipping: false,
                },
            ]);
            await adminClient.query(adminTransitionToStateDocument, {
                id: placed.id,
                state: 'PaymentSettled',
            });
        });

        // Each adjustment is judged against the stored quantity, so a line is adjusted at most
        // once, and not after addItems changed it
        it.each([
            {
                name: 'adds units to a line and lowers it',
                addItems: [{ productVariantId: 'T_1', quantity: 2 }],
                adjust: [2],
                error: 'cannot both add units to the OrderLine',
            },
            {
                name: 'adds units to a line and sets it above its stored quantity',
                addItems: [{ productVariantId: 'T_1', quantity: 2 }],
                adjust: [4],
                error: 'cannot both add units to the OrderLine',
            },
            {
                name: 'adjusts a line twice',
                addItems: [],
                adjust: [2, 1],
                error: 'can adjust the OrderLine with the id',
            },
            {
                name: 'lowers a line twice by the same quantity',
                addItems: [],
                adjust: [1, 1],
                error: 'can adjust the OrderLine with the id',
            },
        ])('refuses a modifyOrder that $name', async ({ addItems, adjust, error }) => {
            const placed = await placeOrder([{ variantId: 'T_1', quantity: 3 }]);
            const before = await loadOrder(placed.id);
            const stockBefore = await stockState(before.lines.map(l => l.id));
            await adminClient.query(adminTransitionToStateDocument, { id: placed.id, state: 'Modifying' });
            await expect(
                adminClient.query(modifyOrderDocument, {
                    input: {
                        dryRun: false,
                        orderId: placed.id,
                        addItems,
                        adjustOrderLines: adjust.map(quantity => ({
                            orderLineId: placed.lines[0].id,
                            quantity,
                        })),
                    },
                }),
            ).rejects.toThrow(error);
            const after = await loadOrder(placed.id);
            expect(snapshotOf(after)).toEqual({ ...snapshotOf(before), state: 'Modifying' });
            expect(await stockState(before.lines.map(l => l.id))).toEqual(stockBefore);
            expect(await cancellationLines(before.lines[0].id)).toEqual([]);
            await adminClient.query(adminTransitionToStateDocument, {
                id: placed.id,
                state: 'PaymentSettled',
            });
        });

        it('cancels every unit of a line whose partial cancellation is refused', async () => {
            const placed = await placeOrder([
                { variantId: 'T_1', quantity: 3 },
                { variantId: 'T_2', quantity: 1 },
            ]);
            const before = await loadOrder(placed.id);
            const lineId = placed.lines[0].id;
            // A price break: the remaining units cost more each, so a partial cancellation raises the line
            (strategy as any).priceCancellation = (_ctx: any, order: any, cancellation: any, previous: any) =>
                Promise.resolve({
                    ...previous,
                    lines: previous.lines.map((l: any) => {
                        const cancelled = cancellation.lines.find(
                            (c: any) => String(c.orderLineId) === String(l.orderLineId),
                        );
                        if (!cancelled) {
                            return l;
                        }
                        const quantity = order.lines.find(
                            (ol: any) => String(ol.id) === String(l.orderLineId),
                        ).quantity;
                        return quantity === cancelled.quantity
                            ? {
                                  ...l,
                                  linePrice: 0,
                                  linePriceWithTax: 0,
                                  adjustments: l.adjustments.map((a: any) => ({
                                      ...a,
                                      amount: 0,
                                      amountWithTax: 0,
                                  })),
                                  charges: [],
                                  taxLines: l.taxLines.map((t: any) => ({ ...t, amount: 0, taxBase: 0 })),
                              }
                            : { ...l, linePrice: l.linePrice + 1, linePriceWithTax: l.linePriceWithTax + 1 };
                    }),
                });
            try {
                const { cancelOrder: partial } = await adminClient.query(cancelOrderWithErrorDocument, {
                    input: { orderId: placed.id, lines: [{ orderLineId: lineId, quantity: 1 }] },
                });
                expect(partial).toMatchObject({ errorCode: 'CANCELLATION_WOULD_INCREASE_TOTAL_ERROR' });
                const { cancelOrder: whole } = await adminClient.query(cancelOrderWithErrorDocument, {
                    input: { orderId: placed.id, lines: [{ orderLineId: lineId, quantity: 3 }] },
                });
                expect(whole).toMatchObject({ id: placed.id });
            } finally {
                delete (strategy as any).priceCancellation;
            }
            const rows = await cancellationLines(lineId.replace('T_', ''));
            expect(rows).toHaveLength(1);
            expect(rows[0].priceWithTax).toBe(
                before.lines.find(l => String(l.id) === lineId.replace('T_', ''))!.proratedLinePriceWithTax,
            );
        });

        it('rolls back a modifyOrder whose lower quantity would be a refused cancellation', async () => {
            const placed = await placeOrder([{ variantId: 'T_2', quantity: 3 }]);
            const before = await loadOrder(placed.id);
            await adminClient.query(adminTransitionToStateDocument, { id: placed.id, state: 'Modifying' });
            // Prices the remaining units a cent higher than the paid line
            (strategy as any).priceCancellation = (_ctx: any, _order: any, _lines: any, previous: any) =>
                Promise.resolve({
                    ...previous,
                    lines: previous.lines.map((l: any) => ({
                        ...l,
                        linePrice: l.linePrice + 1,
                        linePriceWithTax: l.linePriceWithTax + 1,
                    })),
                });
            try {
                await expect(
                    adminClient.query(modifyOrderDocument, {
                        input: {
                            dryRun: false,
                            orderId: placed.id,
                            adjustOrderLines: [{ orderLineId: placed.lines[0].id, quantity: 2 }],
                        },
                    }),
                ).rejects.toThrow(
                    'The cancellation would raise the total of the Order or the value of one of its lines',
                );
            } finally {
                delete (strategy as any).priceCancellation;
            }
            const after = await loadOrder(placed.id);
            expect(after.lines[0].quantity).toBe(3);
            expect(snapshotOf(after)).toEqual({ ...snapshotOf(before), state: 'Modifying' });
            expect(await cancellationLines(before.lines[0].id)).toEqual([]);
            await adminClient.query(adminTransitionToStateDocument, {
                id: placed.id,
                state: 'PaymentSettled',
            });
        });
    });

    // OSS-1823
    describe('tax line amounts', () => {
        type TaxedOrder = {
            lines: Array<{ proratedLinePrice: number; proratedLinePriceWithTax: number; taxLines: any[] }>;
            shippingLines: Array<{
                discountedPrice: number;
                discountedPriceWithTax: number;
                taxLines: any[];
            }>;
            surcharges: Array<{ price: number; priceWithTax: number; taxLines: any[] }>;
        };

        /** Every tax line has a numeric amount, and the amounts of a part add up to its tax. */
        function expectTaxAmountsAddUp(order: TaxedOrder) {
            const parts = [
                ...order.lines.map(l => ({
                    taxLines: l.taxLines,
                    tax: l.proratedLinePriceWithTax - l.proratedLinePrice,
                })),
                ...order.shippingLines.map(s => ({
                    taxLines: s.taxLines,
                    tax: s.discountedPriceWithTax - s.discountedPrice,
                })),
                ...order.surcharges.map(s => ({ taxLines: s.taxLines, tax: s.priceWithTax - s.price })),
            ];
            expect(parts.length).toBeGreaterThan(0);
            for (const { taxLines, tax } of parts) {
                expect(taxLines.length).toBeGreaterThan(0);
                for (const taxLine of taxLines) {
                    expect(typeof taxLine.amount).toBe('number');
                }
                expect(taxLines.reduce((total, t) => total + t.amount, 0)).toBe(tax);
            }
        }

        async function adminOrder(id: string) {
            const { order } = await adminClient.query(orderTaxAmountsDocument, { id });
            return order!;
        }

        it('has an amount on every tax line of a cart, a placed order, a modification and a cancellation', async () => {
            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 3 });
            await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_2', quantity: 2 });
            await shopClient.query(applyCouponCodeDocument, { couponCode: 'ONE_OFF' });
            await proceedToArrangingPayment(shopClient);
            const { activeOrder } = await shopClient.query(activeOrderTaxAmountsDocument);
            expectTaxAmountsAddUp(activeOrder!);
            expect(activeOrder!.shippingLines.length).toBe(1);

            const placed: any = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            expect(placed.state).toBe('PaymentSettled');
            expectTaxAmountsAddUp(await adminOrder(placed.id));

            const payment: any = await connection.rawConnection
                .getRepository('Payment')
                .findOneOrFail({ where: { order: { id: placed.id.replace('T_', '') } } });
            await adminClient.query(adminTransitionToStateDocument, { id: placed.id, state: 'Modifying' });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: placed.id,
                    adjustOrderLines: [{ orderLineId: placed.lines[0].id, quantity: 2 }],
                    surcharges: [
                        {
                            description: 'Packaging',
                            sku: 'PACK',
                            price: 333,
                            priceIncludesTax: false,
                            taxRate: 20,
                            taxDescription: 'VAT',
                        },
                    ],
                    refund: { paymentId: `T_${String(payment.id)}` },
                    options: { freezePromotions: true },
                },
            });
            expect(modifyOrder).toMatchObject({ id: placed.id });
            const modified = await adminOrder(placed.id);
            expect(modified.surcharges.length).toBe(1);
            expectTaxAmountsAddUp(modified);
            await adminClient.query(adminTransitionToStateDocument, {
                id: placed.id,
                state: 'PaymentSettled',
            });

            const { cancelOrder } = await adminClient.query(cancelOrderWithErrorDocument, {
                input: { orderId: placed.id, lines: [{ orderLineId: placed.lines[1].id, quantity: 1 }] },
            });
            expect(cancelOrder).toMatchObject({ id: placed.id });
            expectTaxAmountsAddUp(await adminOrder(placed.id));
        });
    });

    // OSS-1819
    // OSS-1821
    describe('modifications that lower a quantity', () => {
        async function lowerQuantity(
            placed: { id: string; lines: Array<{ id: string }> },
            options: any,
            customFields?: Record<string, string>,
        ) {
            const payment: any = await connection.rawConnection
                .getRepository('Payment')
                .findOneOrFail({ where: { order: { id: placed.id.replace('T_', '') } } });
            await adminClient.query(adminTransitionToStateDocument, { id: placed.id, state: 'Modifying' });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId: placed.id,
                    adjustOrderLines: [
                        {
                            orderLineId: placed.lines[0].id,
                            quantity: 1,
                            ...(customFields ? { customFields } : {}),
                        } as any,
                    ],
                    refund: { paymentId: `T_${String(payment.id)}` },
                    options,
                },
            });
            expect(modifyOrder).toMatchObject({ id: placed.id });
        }

        it('keeps the paid per-unit value of a lowered line, to the cent', async () => {
            const placed = await placeOrder([{ variantId: 'T_1', quantity: 3 }], 'ONE_OFF');
            const paid = await loadOrder(placed.id);
            const paidLine = paid.lines[0];
            await lowerQuantity(placed, { freezePromotions: true });

            expect(lastPriceOrderInput!.keptLines!.map(l => String(l.orderLineId))).toEqual([
                String(paidLine.id),
            ]);
            expect(lastPriceOrderInput!.changedLineIds).toEqual([]);
            const rows = await cancellationLines(paidLine.id);
            expect(rows.map(r => r.quantity)).toEqual([2]);
            const after = await loadOrder(placed.id);
            const line = after.lines[0];
            expect(line.quantity).toBe(1);
            expect(line.proratedLinePriceWithTax).toBe(
                paidLine.proratedLinePriceWithTax - rows[0].priceWithTax,
            );
            expect(line.proratedLinePrice).toBe(paidLine.proratedLinePrice - rows[0].price);
            expect(line.taxLines[0].amount).toBe(paidLine.taxLines[0].amount - rows[0].taxLines[0].amount);
            expect(line.adjustments[0].amount).toBe(
                paidLine.adjustments[0].amount - rows[0].adjustments[0].amount,
            );
            expect(after.totalWithTax).toBe(paid.totalWithTax - rows[0].priceWithTax);
        });

        it('prices the lowered line again with recalculateTax, from the current rates', async () => {
            const placed = await placeOrder([{ variantId: 'T_1', quantity: 3 }], 'ONE_OFF');
            const paid = await loadOrder(placed.id);
            const variant: any = await connection.rawConnection
                .getRepository('ProductVariant')
                .findOneOrFail({ where: { id: paid.lines[0].productVariantId } });
            const rate: any = await connection.rawConnection.getRepository('TaxRate').findOneOrFail({
                where: { zone: { id: paid.taxZoneId }, category: { id: variant.taxCategoryId } },
            });
            expect(paid.lines[0].taxLines[0].taxRate).toBe(rate.value);
            await adminClient.query(updateTaxRateDocument, {
                input: { id: `T_${String(rate.id)}`, value: 25 },
            });
            try {
                await lowerQuantity(placed, { freezePromotions: true, recalculateTax: true });
                expect(lastPriceOrderInput!.keptLines).toHaveLength(1);
                const line = (await loadOrder(placed.id)).lines[0];
                expect(line.quantity).toBe(1);
                // 129900 less its 33 share of the 1.00 off, taxed at the new 25%
                expect(line.proratedLinePrice).toBe(129867);
                expect(line.taxLines.map(t => [t.taxRate, t.amount])).toEqual([[25, 32467]]);
            } finally {
                await adminClient.query(updateTaxRateDocument, {
                    input: { id: `T_${String(rate.id)}`, value: rate.value },
                });
            }
        });

        it('prices a lowered line whose custom fields change as a changed line', async () => {
            const placed = await placeOrder([{ variantId: 'T_1', quantity: 3 }]);
            await lowerQuantity(placed, { freezePromotions: true }, { giftNote: 'For Sam' });
            expect(lastPriceOrderInput!.keptLines).toBeUndefined();
            expect(lastPriceOrderInput!.changedLineIds.map(String)).toEqual([
                placed.lines[0].id.replace('T_', ''),
            ]);
            const line = (await loadOrder(placed.id)).lines[0];
            expect(line.quantity).toBe(1);
            expect((line.customFields as any).giftNote).toBe('For Sam');
        });
    });

    // OSS-1821
    describe('surcharge ownership', () => {
        const orderSurchargesDocument = adminGraphql(`
            query OrderSurcharges($id: ID!) {
                order(id: $id) {
                    surchargeTotalWithTax
                    totalWithTax
                    surcharges {
                        sku
                        source
                        priceWithTax
                    }
                }
            }
        `);

        const modifyOrderSurchargesDocument = adminGraphql(`
            mutation ModifyOrderSurcharges($input: ModifyOrderInput!) {
                modifyOrder(input: $input) {
                    ... on Order {
                        surcharges {
                            id
                            sku
                            source
                        }
                    }
                    ... on ErrorResult {
                        errorCode
                        message
                    }
                }
            }
        `);

        async function surchargeRows(orderId: string) {
            return connection.rawConnection
                .getRepository('Surcharge')
                .find({ where: { order: { id: orderId.replace('T_', '') } } }) as Promise<any[]>;
        }

        it("replaces the strategy's own part on every run, and keeps it through a partial cancellation", async () => {
            handlingFee = 50;
            try {
                const placed = await placeOrder([{ variantId: 'T_1', quantity: 2 }]);
                // Many runs priced the cart: each replaced the part of the run before it
                const rows = await surchargeRows(placed.id);
                expect(rows.map(r => [r.sku, r.source, r.priceWithTax])).toEqual([
                    ['HANDLING', 'PRICING', 50],
                ]);
                const { order } = await adminClient.query(orderSurchargesDocument, { id: placed.id });
                expect(order!.surcharges).toEqual([{ sku: 'HANDLING', source: 'PRICING', priceWithTax: 50 }]);
                expect(order!.surchargeTotalWithTax).toBe(50);

                // A cancellation keeps the strategy's part as paid until the last line goes
                await adminClient.query(cancelOrderDocument, {
                    input: { orderId: placed.id, lines: [{ orderLineId: placed.lines[0].id, quantity: 1 }] },
                });
                const afterPartial = await surchargeRows(placed.id);
                expect(afterPartial.map(r => [r.id, r.priceWithTax])).toEqual([[rows[0].id, 50]]);

                await adminClient.query(cancelOrderDocument, {
                    input: { orderId: placed.id, lines: [{ orderLineId: placed.lines[0].id, quantity: 1 }] },
                });
                const cancelled = await loadOrder(placed.id);
                expect(cancelled.surcharges.map(s => [s.id, s.priceWithTax])).toEqual([[rows[0].id, 0]]);
                expect(cancelled.surchargeTotalWithTax).toBe(0);
            } finally {
                handlingFee = undefined;
            }
        });

        it("keeps the ID of the strategy's part, and returns it with an ID from a dry run", async () => {
            handlingFee = 50;
            try {
                const placed = await placeOrder([{ variantId: 'T_1', quantity: 1 }]);
                const [part] = await surchargeRows(placed.id);
                await adminClient.query(adminTransitionToStateDocument, {
                    id: placed.id,
                    state: 'Modifying',
                });
                const { modifyOrder } = await adminClient.query(modifyOrderSurchargesDocument, {
                    input: {
                        dryRun: true,
                        orderId: placed.id,
                        surcharges: [
                            { description: 'Gift wrap', sku: 'WRAP', price: 300, priceIncludesTax: true },
                        ],
                    },
                });
                expect(
                    (modifyOrder as any).surcharges.map((s: any) => [s.sku, s.source, s.id != null]),
                ).toEqual([
                    ['WRAP', 'INTENT', true],
                    ['HANDLING', 'PRICING', true],
                ]);
                expect((modifyOrder as any).surcharges[1].id).toBe(`T_${String(part.id)}`);
                // The dry run is rolled back
                expect((await surchargeRows(placed.id)).map(r => [r.id, r.sku])).toEqual([
                    [part.id, 'HANDLING'],
                ]);
            } finally {
                handlingFee = undefined;
            }
        });

        it("prices a surcharge from addSurchargeToOrder together with the strategy's part", async () => {
            handlingFee = 50;
            try {
                await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: 'T_1',
                    quantity: 1,
                });
                const orderId = String((addItemToOrder as any).id).replace('T_', '');
                const [part] = await surchargeRows(orderId);
                const orderService = server.app.get(OrderService);
                const added = await orderService.addSurchargeToOrder(ctx, orderId, {
                    description: 'Gift wrap',
                    listPrice: 300,
                    listPriceIncludesTax: true,
                });
                expect((added as Order).surchargeTotalWithTax).toBe(350);
                const rows = await surchargeRows(orderId);
                expect(rows.map(r => [r.sku, r.source, r.priceWithTax]).sort()).toEqual([
                    ['', 'INTENT', 300],
                    ['HANDLING', 'PRICING', 50],
                ]);
                expect(rows.find(r => r.source === 'PRICING').id).toBe(part.id);
                await shopClient.query(removeAllOrderLinesDocument);
                for (const row of rows.filter(r => r.source === 'INTENT')) {
                    await orderService.removeSurchargeFromOrder(ctx, orderId, row.id);
                }
            } finally {
                handlingFee = undefined;
            }
        });

        it('shows a surcharge an admin added, and one stored before v4, as intent', async () => {
            const placed = await placeOrder([{ variantId: 'T_1', quantity: 1 }]);
            await adminClient.query(adminTransitionToStateDocument, { id: placed.id, state: 'Modifying' });
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    orderId: placed.id,
                    dryRun: false,
                    surcharges: [
                        { description: 'Gift wrap', sku: 'WRAP', price: 300, priceIncludesTax: true },
                    ],
                },
            });
            expect((modifyOrder as any).errorCode).toBeUndefined();
            const [row] = await surchargeRows(placed.id);
            expect(row.source).toBe('INTENT');
            await connection.rawConnection.getRepository('Surcharge').update(row.id, { source: null });
            const { order } = await adminClient.query(orderSurchargesDocument, { id: placed.id });
            expect(order!.surcharges).toEqual([{ sku: 'WRAP', source: 'INTENT', priceWithTax: 300 }]);
        });
    });

    // OSS-1821
    describe('a negative total', () => {
        const modifyOrderWithErrorDocument = adminGraphql(`
            mutation ModifyOrderWithNegativeTotal($input: ModifyOrderInput!) {
                modifyOrder(input: $input) {
                    ... on Order {
                        id
                    }
                    ... on OrderTotalWouldBeNegativeError {
                        errorCode
                        totalWithTax
                    }
                    ... on ErrorResult {
                        errorCode
                        message
                    }
                }
            }
        `);

        it('refuses a modification whose voucher surcharge is larger than the Order, and stores nothing', async () => {
            const placed = await placeOrder([{ variantId: 'T_1', quantity: 1 }]);
            await adminClient.query(adminTransitionToStateDocument, { id: placed.id, state: 'Modifying' });
            const before = await loadOrder(placed.id);
            const modifications = await connection.rawConnection
                .getRepository('OrderModification')
                .count({ where: { order: { id: before.id } } });
            const { modifyOrder } = await adminClient.query(modifyOrderWithErrorDocument, {
                input: {
                    dryRun: false,
                    orderId: placed.id,
                    surcharges: [
                        { description: 'Voucher', sku: 'VOUCHER', price: -1_000_000, priceIncludesTax: true },
                    ],
                },
            });
            expect(modifyOrder).toEqual({
                errorCode: 'ORDER_TOTAL_WOULD_BE_NEGATIVE_ERROR',
                totalWithTax: before.totalWithTax - 1_000_000,
                message: 'The Surcharge would make the total of the Order negative',
            });
            const after = await loadOrder(placed.id);
            expect(snapshotOf(after)).toEqual(snapshotOf(before));
            expect(
                await connection.rawConnection
                    .getRepository('OrderModification')
                    .count({ where: { order: { id: before.id } } }),
            ).toBe(modifications);
        });

        it('refuses a surcharge from addSurchargeToOrder outside a transaction, without saving it', async () => {
            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_1',
                quantity: 1,
            });
            const orderId = String((addItemToOrder as any).id).replace('T_', '');
            const orderService = server.app.get(OrderService);
            const before = await loadOrder(orderId);

            const refused = await orderService.addSurchargeToOrder(ctx, orderId, {
                description: 'Voucher',
                listPrice: -1_000_000,
                listPriceIncludesTax: true,
            });
            expect(refused).toMatchObject({
                errorCode: 'ORDER_TOTAL_WOULD_BE_NEGATIVE_ERROR',
                totalWithTax: before.totalWithTax - 1_000_000,
            });
            expect(snapshotOf(await loadOrder(orderId))).toEqual(snapshotOf(before));

            const added = await orderService.addSurchargeToOrder(ctx, orderId, {
                description: 'Voucher',
                listPrice: -100,
                listPriceIncludesTax: true,
            });
            expect((added as Order).totalWithTax).toBe(before.totalWithTax - 100);
            const stored = await loadOrder(orderId);
            expect(stored.surcharges.map(s => [s.source, s.priceWithTax])).toEqual([['INTENT', -100]]);
            expect(stored.totalWithTax).toBe(before.totalWithTax - 100);
            expect(stored.surchargeTotalWithTax).toBe(-100);
            await orderService.removeSurchargeFromOrder(ctx, orderId, stored.surcharges[0].id);
            // Leaves the active Order empty for the tests below
            await shopClient.query(removeAllOrderLinesDocument);
        });
    });

    describe('stability', () => {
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
            expect(snapshots[0].lines[0].adjustments).toHaveLength(1);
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
    // OSS-1819
    describe('Shop API', () => {
        const activeOrderPricingDocument = graphql(`
            query ActiveOrderPricing {
                activeOrder {
                    subTotalWithTax
                    surchargeTotal
                    surchargeTotalWithTax
                    shippingWithTax
                    totalWithTax
                    pricingStatus
                    charges {
                        amount
                    }
                    taxSummary {
                        code
                        taxRate
                    }
                    lines {
                        proratedLinePriceWithTax
                        charges {
                            adjustmentSource
                            amount
                            amountWithTax
                        }
                        discounts {
                            adjustmentSource
                            amount
                            amountWithTax
                        }
                    }
                    shippingLines {
                        charges {
                            amount
                        }
                    }
                }
            }
        `);

        it('exposes the stored totals, status and charges', async () => {
            const { activeOrder } = await shopClient.query(activeOrderPricingDocument);
            const order = activeOrder!;
            expect(order.pricingStatus).toBe('FINAL');
            expect(order.surchargeTotal).toBe(0);
            expect(order.surchargeTotalWithTax).toBe(0);
            expect(order.charges).toEqual([]);
            expect(order.lines.every(line => line.charges.length === 0)).toBe(true);
            expect(order.shippingLines[0].charges).toEqual([]);
            expect(order.taxSummary.every(row => row.code === null)).toBe(true);
            const discount = order.lines.flatMap(line => line.discounts).reduce((t, d) => t + d.amount, 0);
            expect(discount).toBe(-100);
            const linesTotal = order.lines.reduce((t, line) => t + line.proratedLinePriceWithTax, 0);
            expect(order.subTotalWithTax).toBe(linesTotal);
            expect(order.totalWithTax).toBe(
                order.subTotalWithTax + order.surchargeTotalWithTax + order.shippingWithTax,
            );
        });
    });
});
