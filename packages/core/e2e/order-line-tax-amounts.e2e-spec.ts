import {
    DefaultTaxLineCalculationStrategy,
    mergeConfig,
    Order,
    OrderTaxLinesResult,
    RequestContext,
    TaxLine,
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
 * Spike B (OSS-1606): written against v4's hook. It answers for the whole Order in one call, and
 * `calculate()` gives the rates (RFC 6.2, 9b Q1). Spike A ran the 3.9 version through an adapter.
 */
class ErpTaxLineCalculationStrategy implements TaxLineCalculationStrategy {
    static calls = 0;
    private rates = new DefaultTaxLineCalculationStrategy();

    calculate(...args: Parameters<TaxLineCalculationStrategy['calculate']>) {
        return this.rates.calculate(...args);
    }

    async calculateOrderTaxLines(ctx: RequestContext, order: Order): Promise<OrderTaxLinesResult> {
        ErpTaxLineCalculationStrategy.calls++;
        const plusOne = (
            base: number,
            taxLines: TaxLine[],
        ): OrderTaxLinesResult['lines'][number]['taxLines'] =>
            taxLines.map(t => ({
                description: t.description,
                taxRate: t.taxRate,
                amount: Math.round((base * t.taxRate) / 100) + 1,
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
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [singleStageRefundablePaymentMethod] },
            taxOptions: { taxLineCalculationStrategy: new ErpTaxLineCalculationStrategy() },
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
        // Spike A (OSS-1605): since v4 the subTotal is the lines only and the surcharge's tax is
        // in surchargeTotal (RFC 6.1). v3: subTotalWithTax - subTotal = line tax + 201.
        expect(order.subTotalWithTax - order.subTotal).toBe(
            line.proratedLinePriceWithTax - line.proratedLinePrice,
        );
        expect(order.surchargeTotalWithTax - order.surchargeTotal).toBe(201);
    });
});
