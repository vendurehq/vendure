import { TaxLine } from '@vendure/common/lib/generated-types';
import {
    DefaultTaxLineCalculationStrategy,
    mergeConfig,
    Order,
    OrderTaxLinesResult,
    RequestContext,
    TaxLineCalculationStrategy,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { singleStageRefundablePaymentMethod } from './fixtures/test-payment-methods';
import { graphql as adminGraphql } from './graphql/graphql-admin';
import { graphql } from './graphql/graphql-shop';
import {
    adminTransitionToStateDocument,
    cancelOrderDocument,
    modifyOrderDocument,
    refundOrderDocument,
} from './graphql/shared-definitions';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

/**
 * Stands in for an ERP that calculates the tax itself and rounds it its own way. It adds one minor
 * unit to the tax that the rate gives, so the tests can tell its amount from Vendure's own result.
 *
 * It answers for the whole Order in one call, and `calculate()` gives the rates. `extra` sets how
 * much it adds, so a test can change its answer.
 */
class ErpTaxLineCalculationStrategy implements TaxLineCalculationStrategy {
    extra = 1;
    private rates = new DefaultTaxLineCalculationStrategy();

    calculate(...args: Parameters<TaxLineCalculationStrategy['calculate']>) {
        return this.rates.calculate(...args);
    }

    async calculateOrderTaxLines(ctx: RequestContext, order: Order): Promise<OrderTaxLinesResult> {
        const plusOne = (
            base: number,
            taxLines: TaxLine[],
        ): OrderTaxLinesResult['lines'][number]['taxLines'] =>
            taxLines.map(t => ({
                description: t.description,
                taxRate: t.taxRate,
                amount: Math.round((base * t.taxRate) / 100) + this.extra,
            }));
        return {
            lines: order.lines.map(line => ({
                orderLineId: line.id,
                taxLines: plusOne(
                    line.listPriceIncludesTax ? line.proratedLinePriceWithTax : line.proratedLinePrice,
                    line.taxLines,
                ),
            })),
            shippingLines: order.shippingLines.map(s => ({
                shippingLineId: s.id,
                taxLines: plusOne(
                    s.listPriceIncludesTax ? s.discountedPriceWithTax : s.discountedPrice,
                    s.taxLines,
                ),
            })),
            surcharges: order.surcharges.map(s => ({
                surchargeId: s.id,
                taxLines: plusOne(s.price, s.taxLines),
            })),
        };
    }
}

const previewRefundDocument = adminGraphql(`
    query PreviewTaxAmountRefund($orderId: ID!, $lines: [OrderLineInput!]!) {
        previewRefundLineTotal(orderId: $orderId, lines: $lines)
    }
`);

const activeOrderTaxesDocument = graphql(`
    query ActiveOrderTaxes {
        activeOrder {
            id
            subTotal
            subTotalWithTax
            shipping
            shippingWithTax
            shippingLines {
                taxLines {
                    taxRate
                    amount
                }
            }
            taxSummary {
                taxRate
                taxBase
                taxTotal
            }
            lines {
                id
                quantity
                proratedLinePrice
                proratedLinePriceWithTax
                proratedUnitPriceWithTax
                taxRate
                taxLines {
                    taxRate
                    amount
                }
            }
        }
    }
`);

const addItemDocument = graphql(`
    mutation AddItemForTaxAmounts($productVariantId: ID!, $quantity: Int!) {
        addItemToOrder(productVariantId: $productVariantId, quantity: $quantity) {
            ... on Order {
                id
            }
        }
    }
`);

const orderTaxesDocument = adminGraphql(`
    query OrderTaxes($id: ID!) {
        order(id: $id) {
            id
            subTotal
            subTotalWithTax
            surchargeTotal
            surchargeTotalWithTax
            surcharges {
                price
                priceWithTax
                taxLines {
                    taxRate
                    amount
                }
            }
            lines {
                id
                quantity
                proratedLinePrice
                proratedLinePriceWithTax
                proratedUnitPriceWithTax
                taxLines {
                    amount
                }
            }
        }
    }
`);

// OSS-1507: a TaxLineCalculationStrategy can return the absolute tax of a line
describe('OrderLine tax amounts from a TaxLineCalculationStrategy', () => {
    const erp = new ErpTaxLineCalculationStrategy();
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [singleStageRefundablePaymentMethod] },
            taxOptions: { taxLineCalculationStrategy: erp },
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData: {
                ...initialData,
                paymentMethods: [
                    {
                        name: singleStageRefundablePaymentMethod.code,
                        handler: { code: singleStageRefundablePaymentMethod.code, arguments: [] },
                    },
                ],
            },
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    let orderId: string;
    let lineId: string;
    let paymentId: string;
    let paidLineTotal: number;

    it('uses the amount as the tax of the line and the order', async () => {
        await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
        await shopClient.query(addItemDocument, { productVariantId: 'T_1', quantity: 3 });
        const { activeOrder } = await shopClient.query(activeOrderTaxesDocument);
        if (!activeOrder) throw new Error('Expected an active order');
        const [line] = activeOrder.lines;
        const rateTax = Math.round((line.proratedLinePrice * line.taxRate) / 100);
        const amount = line.taxLines[0].amount;

        expect(amount).toBe(rateTax + 1);
        expect(line.taxLines[0].taxRate).toBe(line.taxRate);
        expect(line.proratedLinePriceWithTax - line.proratedLinePrice).toBe(amount);
        expect(activeOrder.subTotalWithTax - activeOrder.subTotal).toBe(amount);
        expect(activeOrder.taxSummary).toEqual([
            { taxRate: line.taxRate, taxBase: line.proratedLinePrice, taxTotal: amount },
        ]);
        lineId = line.id;
    });

    it('keeps the amount through checkout and payment', async () => {
        await proceedToArrangingPayment(shopClient, 0);
        const { activeOrder } = await shopClient.query(activeOrderTaxesDocument);
        if (!activeOrder) throw new Error('Expected an active order');
        const order = await addPaymentToOrder(shopClient, singleStageRefundablePaymentMethod);
        const payment = order.payments?.[0];
        if (!payment) throw new Error('Expected a payment');

        expect(payment.amount).toBe(order.totalWithTax);
        expect(order.subTotalWithTax).toBe(activeOrder.subTotalWithTax);
        // The shipping tax is the strategy's amount too.
        const [shippingTaxLine] = activeOrder.shippingLines[0].taxLines;
        expect(shippingTaxLine.amount).toBe(
            Math.round((activeOrder.shipping * shippingTaxLine.taxRate) / 100) + 1,
        );
        expect(activeOrder.shippingWithTax - activeOrder.shipping).toBe(shippingTaxLine.amount);
        expect(order.shippingWithTax).toBe(activeOrder.shippingWithTax);
        paidLineTotal = activeOrder.lines[0].proratedLinePriceWithTax;
        orderId = order.id;
        paymentId = payment.id;
    });

    it('gives the remaining units their share of the amount after a partial cancellation', async () => {
        const before = (await adminClient.query(orderTaxesDocument, { id: orderId })).order;
        if (!before) throw new Error('Expected an order');
        const lineBefore = before.lines[0];
        const amount = lineBefore.proratedLinePriceWithTax - lineBefore.proratedLinePrice;

        await adminClient.query(cancelOrderDocument, {
            input: { orderId, lines: [{ orderLineId: lineId, quantity: 1 }] },
        });
        const after = (await adminClient.query(orderTaxesDocument, { id: orderId })).order;
        if (!after) throw new Error('Expected an order');
        const lineAfter = after.lines[0];

        expect(lineAfter.quantity).toBe(2);
        expect(lineAfter.proratedLinePriceWithTax - lineAfter.proratedLinePrice).toBe(
            Math.round((amount * 2) / 3),
        );
        expect(after.subTotalWithTax - after.subTotal).toBe(
            lineAfter.proratedLinePriceWithTax - lineAfter.proratedLinePrice,
        );
        // The stored amount is the tax of the remaining units.
        expect(lineAfter.taxLines[0].amount).toBe(
            lineAfter.proratedLinePriceWithTax - lineAfter.proratedLinePrice,
        );
    });

    it('refunds the cancelled and remaining units for exactly what was paid', async () => {
        const { order } = await adminClient.query(orderTaxesDocument, { id: orderId });
        if (!order) throw new Error('Expected an order');
        const totals: number[] = [];
        for (let i = 0; i < 3; i++) {
            const lines = [{ orderLineId: lineId, quantity: 1 }];
            const { previewRefundLineTotal } = await adminClient.query(previewRefundDocument, {
                orderId,
                lines,
            });
            const { refundOrder } = await adminClient.query(refundOrderDocument, {
                input: { lines, paymentId, amount: previewRefundLineTotal },
            });
            totals.push((refundOrder as { total: number }).total);
        }

        expect(totals.reduce((sum, total) => sum + total, 0)).toBe(paidLineTotal);
    });

    it('stores the amount of a surcharge added by an order modification', async () => {
        await adminClient.query(adminTransitionToStateDocument, { id: orderId, state: 'Modifying' });
        await adminClient.query(modifyOrderDocument, {
            input: {
                orderId,
                dryRun: false,
                surcharges: [
                    {
                        description: 'Handling',
                        sku: 'handling',
                        price: 1000,
                        priceIncludesTax: false,
                        taxRate: 20,
                        taxDescription: 'VAT',
                    },
                ],
            },
        });
        // A fresh query reads the surcharge from the database.
        const { order } = await adminClient.query(orderTaxesDocument, { id: orderId });
        if (!order) throw new Error('Expected an order');
        const [surcharge] = order.surcharges;
        const [line] = order.lines;

        // The rate would give 200.
        expect(surcharge.taxLines[0].amount).toBe(201);
        expect(surcharge.priceWithTax).toBe(1201);
        // The subTotal is the lines only, and the surcharge's tax is in surchargeTotal.
        expect(order.subTotalWithTax - order.subTotal).toBe(
            line.proratedLinePriceWithTax - line.proratedLinePrice,
        );
        expect(order.surchargeTotalWithTax - order.surchargeTotal).toBe(201);
    });

    // OSS-1822: a placed order keeps the tax that was paid on an unchanged line
    describe('a placed order when the ERP answers differently', () => {
        let placedOrderId: string;
        let keptLineId: string;
        let changedLineId: string;

        const linesOf = async () => {
            const { order } = await adminClient.query(orderTaxesDocument, { id: placedOrderId });
            if (!order) throw new Error('Expected an order');
            const byId = (id: string) => {
                const line = order.lines.find(l => l.id === id);
                if (!line) throw new Error(`Expected line ${id}`);
                return line;
            };
            return { kept: byId(keptLineId), changed: byId(changedLineId) };
        };
        const rateTaxPlus = (line: { proratedLinePrice: number }, extra: number) =>
            Math.round((line.proratedLinePrice * 20) / 100) + extra;

        beforeAll(async () => {
            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            await shopClient.query(addItemDocument, { productVariantId: 'T_1', quantity: 1 });
            await shopClient.query(addItemDocument, { productVariantId: 'T_2', quantity: 1 });
            const { activeOrder } = await shopClient.query(activeOrderTaxesDocument);
            if (!activeOrder) throw new Error('Expected an active order');
            [keptLineId, changedLineId] = activeOrder.lines.map(l => l.id);
            await proceedToArrangingPayment(shopClient, 0);
            const order = await addPaymentToOrder(shopClient, singleStageRefundablePaymentMethod);
            placedOrderId = order.id;
            await adminClient.query(adminTransitionToStateDocument, {
                id: placedOrderId,
                state: 'Modifying',
            });
        });

        afterAll(() => {
            erp.extra = 1;
        });

        it('keeps the paid amount of an unchanged line and asks again about a changed one', async () => {
            const before = await linesOf();
            expect(before.kept.taxLines[0].amount).toBe(rateTaxPlus(before.kept, 1));
            erp.extra = 5;
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    orderId: placedOrderId,
                    dryRun: false,
                    adjustOrderLines: [{ orderLineId: changedLineId, quantity: 2 }],
                },
            });
            expect((modifyOrder as { message?: string }).message).toBeUndefined();
            const after = await linesOf();
            expect(after.kept.taxLines[0].amount).toBe(before.kept.taxLines[0].amount);
            expect(after.changed.taxLines[0].amount).toBe(rateTaxPlus(after.changed, 5));
        });

        it('takes the new answer for every line with recalculateTax', async () => {
            erp.extra = 7;
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    orderId: placedOrderId,
                    dryRun: false,
                    options: { recalculateTax: true },
                    // A change, so that the modification is not empty.
                    surcharges: [
                        {
                            description: 'Gift wrap',
                            sku: 'gift-wrap',
                            price: 300,
                            priceIncludesTax: false,
                            taxRate: 20,
                            taxDescription: 'VAT',
                        },
                    ],
                },
            });
            expect((modifyOrder as { message?: string }).message).toBeUndefined();
            const after = await linesOf();
            expect(after.kept.taxLines[0].amount).toBe(rateTaxPlus(after.kept, 7));
            expect(after.changed.taxLines[0].amount).toBe(rateTaxPlus(after.changed, 7));
        });

        it('takes a line that a modification added to 0 when it is cancelled, without asking again', async () => {
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    orderId: placedOrderId,
                    dryRun: false,
                    addItems: [{ productVariantId: 'T_3', quantity: 1 }],
                },
            });
            expect((modifyOrder as { message?: string }).message).toBeUndefined();
            const { order: modified } = await adminClient.query(orderTaxesDocument, { id: placedOrderId });
            if (!modified) throw new Error('Expected an order');
            const added = modified.lines.find(l => l.id !== keptLineId && l.id !== changedLineId);
            if (!added) throw new Error('Expected the added line');
            expect(added.taxLines[0].amount).toBe(rateTaxPlus(added, erp.extra));

            const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                input: { orderId: placedOrderId, lines: [{ orderLineId: added.id, quantity: 1 }] },
            });
            expect((cancelOrder as { message?: string }).message).toBeUndefined();
            const { order } = await adminClient.query(orderTaxesDocument, { id: placedOrderId });
            if (!order) throw new Error('Expected an order');
            const cancelled = order.lines.find(l => l.id === added.id);
            expect(cancelled?.quantity).toBe(0);
            // A cancellation is valued from the stored line, so the ERP is not asked again: the line
            // comes to 0, and the Order loses exactly what the line paid.
            expect(cancelled?.taxLines[0].amount).toBe(0);
            expect(cancelled?.proratedLinePriceWithTax).toBe(0);
            expect(order.subTotalWithTax).toBe(modified.subTotalWithTax - added.proratedLinePriceWithTax);
        });

        // OSS-1822: a line that an earlier modification raised keeps what it was paid at that modification.
        it('keeps the paid amount of a line that an earlier modification raised', async () => {
            const before = await linesOf();
            expect(before.changed.quantity).toBe(2);
            erp.extra = 9;
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    orderId: placedOrderId,
                    dryRun: false,
                    // A change that leaves the lines alone.
                    surcharges: [
                        {
                            description: 'Handling',
                            sku: 'handling',
                            price: 200,
                            priceIncludesTax: false,
                            taxRate: 20,
                            taxDescription: 'VAT',
                        },
                    ],
                },
            });
            expect((modifyOrder as { message?: string }).message).toBeUndefined();
            const after = await linesOf();
            expect(after.changed.taxLines[0].amount).toBe(before.changed.taxLines[0].amount);
            expect(after.kept.taxLines[0].amount).toBe(before.kept.taxLines[0].amount);
        });

        // OSS-1822: cancelOrder stores the remaining units' share of the paid tax on the line.
        it('keeps the paid amount of the remaining units of a partially cancelled line', async () => {
            const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                input: { orderId: placedOrderId, lines: [{ orderLineId: changedLineId, quantity: 1 }] },
            });
            expect((cancelOrder as { message?: string }).message).toBeUndefined();
            const before = await linesOf();
            expect(before.changed.quantity).toBe(1);
            erp.extra = 11;
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    orderId: placedOrderId,
                    dryRun: false,
                    surcharges: [
                        {
                            description: 'Packaging',
                            sku: 'packaging',
                            price: 100,
                            priceIncludesTax: false,
                            taxRate: 20,
                            taxDescription: 'VAT',
                        },
                    ],
                },
            });
            expect((modifyOrder as { message?: string }).message).toBeUndefined();
            const after = await linesOf();
            expect(after.changed.taxLines[0].amount).toBe(before.changed.taxLines[0].amount);
            expect(after.changed.taxLines[0].amount).not.toBe(rateTaxPlus(after.changed, 11));
        });
    });
});
