/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    AdjustmentType,
    composeStrategy,
    DefaultOrderPricingStrategy,
    idsAreEqual,
    LanguageCode,
    mergeConfig,
    minimumOrderAmount,
    OrderPriceResult,
    OrderPricingInput,
    OrderPricingStrategy,
    productsPercentageDiscount,
    RequestContext,
    StrategyLayer,
} from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, ErrorResultGuard } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { graphql } from './graphql/graphql-admin';
import {
    adminTransitionToStateDocument,
    createPromotionDocument,
    modifyOrderDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    addPaymentDocument,
    getEligibleShippingMethodsDocument,
    setCustomerDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
    transitionToStateDocument,
} from './graphql/shop-definitions';

/** The SKU of the variant (T_1) that gets a deposit and a loyalty discount. */
const DEPOSIT_SKU = 'L2201308';

/**
 * Adds a 5.00 untaxed deposit and a 1.00 untaxed loyalty discount to one line on every run, as the
 * order pricing guide describes for a layer.
 */
class DepositLayer extends StrategyLayer.passThrough<OrderPricingStrategy>() {
    static priority = 500;

    async priceOrder(ctx: RequestContext, input: OrderPricingInput): Promise<OrderPriceResult> {
        const result = await this.inner.priceOrder(ctx, input);
        return {
            ...result,
            lines: result.lines.map(line => {
                const orderLine = input.order.lines.find(l => idsAreEqual(l.id, line.orderLineId));
                if (orderLine?.productVariant?.sku !== DEPOSIT_SKU) {
                    return line;
                }
                return {
                    ...line,
                    adjustments: [
                        ...line.adjustments,
                        {
                            adjustmentSource: 'E2E_LOYALTY',
                            type: AdjustmentType.OTHER,
                            description: 'Loyalty discount',
                            amount: -100,
                            amountWithTax: -100,
                        },
                    ],
                    charges: [
                        ...line.charges,
                        {
                            adjustmentSource: 'E2E_DEPOSIT',
                            description: 'Deposit',
                            amount: 500,
                            amountWithTax: 500,
                            taxLines: [],
                        },
                    ],
                };
            }),
        };
    }
}

const orderPricesDocument = graphql(`
    query OrderLayerParts($id: ID!) {
        order(id: $id) {
            id
            subTotal
            subTotalWithTax
            totalWithTax
            payments {
                id
            }
            charges {
                adjustmentSource
                amount
                amountWithTax
            }
            lines {
                id
                quantity
                productVariant {
                    sku
                }
                proratedLinePrice
                proratedLinePriceWithTax
                proratedUnitPrice
                proratedUnitPriceWithTax
                discounts {
                    adjustmentSource
                    amount
                    amountWithTax
                }
            }
            taxSummary {
                taxRate
                taxBase
                taxTotal
            }
        }
    }
`);

// The charges and adjustments that a pricing layer adds to a line are rebuilt on every run, so a
// placed order that is priced again keeps its totals.
describe('Charges and adjustments that a pricing layer adds', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
            orderOptions: {
                orderPricingStrategy: composeStrategy<OrderPricingStrategy>(
                    DepositLayer,
                    new DefaultOrderPricingStrategy(),
                ),
            },
        }),
    );
    const guard: ErrorResultGuard<{ id: string; lines: Array<{ id: string }> }> = createErrorResultGuard(
        input => !!input.lines,
    );
    let orderId: string;
    let otherLineId: string;

    async function prices() {
        const { order } = await adminClient.query(orderPricesDocument, { id: orderId });
        return order!;
    }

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
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // 30% off the deposit line: much more than half of its deposit
        const { createPromotion } = await adminClient.query(createPromotionDocument, {
            input: {
                enabled: true,
                translations: [{ languageCode: LanguageCode.en, name: '30% off' }],
                conditions: [
                    {
                        code: minimumOrderAmount.code,
                        arguments: [
                            { name: 'amount', value: '0' },
                            { name: 'taxInclusive', value: 'false' },
                        ],
                    },
                ],
                actions: [
                    {
                        code: productsPercentageDiscount.code,
                        arguments: [
                            { name: 'discount', value: '30' },
                            { name: 'productVariantIds', value: '["T_1"]' },
                        ],
                    },
                ],
            },
        });
        expect((createPromotion as { errorCode?: string }).errorCode).toBeUndefined();
        await shopClient.asAnonymousUser();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('adds the parts once in the cart, however often it is priced', async () => {
        const first = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_1',
            quantity: 3,
        });
        guard.assertSuccess(first.addItemToOrder);
        orderId = first.addItemToOrder.id;
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_2',
            quantity: 1,
        });
        guard.assertSuccess(addItemToOrder);
        otherLineId = addItemToOrder.lines[1].id;
        // Each of these prices the cart again
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_2', quantity: 1 });
        await shopClient.query(setShippingAddressDocument, {
            input: { streetLine1: '1 Test Street', countryCode: 'GB' },
        });
        await shopClient.query(setCustomerDocument, {
            input: { firstName: 'Layer', lastName: 'Parts', emailAddress: 'layer-parts@test.com' },
        });
        const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
        await shopClient.query(setShippingMethodDocument, {
            shippingMethods: [{ shippingMethodId: eligibleShippingMethods[0].id }],
        });

        const cart = await prices();
        expect(cart.charges).toEqual([{ adjustmentSource: 'E2E_DEPOSIT', amount: 500, amountWithTax: 500 }]);
        expect(cart.lines[0].discounts.filter(d => d.adjustmentSource === 'E2E_LOYALTY')).toHaveLength(1);
    });

    it('keeps the totals of a placed order that is priced again', async () => {
        await shopClient.query(transitionToStateDocument, { state: 'ArrangingPayment' });
        const { addPaymentToOrder } = await shopClient.query(addPaymentDocument, {
            input: { method: testSuccessfulPaymentMethod.code, metadata: {} },
        });
        guard.assertSuccess(addPaymentToOrder);
        const placed = await prices();
        const depositLine = placed.lines[0];

        await adminClient.query(adminTransitionToStateDocument, { id: orderId, state: 'Modifying' });
        // Each modification prices the whole order: up by one unit of the other line, then back
        // down, which refunds the difference
        const paymentId = placed.payments![0].id;
        for (const quantity of [3, 2, 3, 2]) {
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId,
                    adjustOrderLines: [{ orderLineId: otherLineId, quantity }],
                    ...(quantity === 2 ? { refunds: [{ paymentId }] } : {}),
                },
            });
            guard.assertSuccess(modifyOrder);
        }

        const repriced = await prices();
        expect(repriced.charges).toEqual(placed.charges);
        expect(repriced.lines[0]).toEqual(depositLine);
        expect(repriced.subTotal).toBe(placed.subTotal);
        expect(repriced.subTotalWithTax).toBe(placed.subTotalWithTax);
        expect(repriced.totalWithTax).toBe(placed.totalWithTax);
        expect(repriced.taxSummary).toEqual(placed.taxSummary);
    });
    it('keeps the deposit, the promotion and the unit prices when the deposit line is lowered', async () => {
        const before = await prices();
        const depositLine = before.lines[0];
        expect(depositLine.discounts.some(d => d.adjustmentSource.startsWith('PROMOTION:'))).toBe(true);
        // 1299.00 less 30% is 909.30 a unit. The prorated unit prices include the layer's parts per
        // unit: 4.00 net and gross (a 5.00 deposit and a 1.00 discount, both untaxed), 1.33 a unit
        // on 3 units. The kept units keep the unit value they were paid with.
        expect([
            depositLine.quantity,
            depositLine.proratedUnitPrice,
            depositLine.proratedUnitPriceWithTax,
        ]).toEqual([3, 91063, 109249]);
        const expected: Record<number, { unit: number; unitWithTax: number; line: number }> = {
            2: { unit: 91130, unitWithTax: 109316, line: 182260 },
            1: { unit: 91330, unitWithTax: 109516, line: 91330 },
        };
        for (const quantity of [2, 1]) {
            const previous = await prices();
            const { modifyOrder } = await adminClient.query(modifyOrderDocument, {
                input: {
                    dryRun: false,
                    orderId,
                    adjustOrderLines: [{ orderLineId: depositLine.id, quantity }],
                    refunds: [{ paymentId: previous.payments![0].id }],
                },
            });
            guard.assertSuccess(modifyOrder);
            const after = await prices();
            const line = after.lines[0];
            expect(line.quantity).toBe(quantity);
            expect(after.charges).toEqual(before.charges);
            expect(line.discounts.filter(d => d.adjustmentSource === 'E2E_LOYALTY')).toHaveLength(1);
            expect(line.discounts).toHaveLength(depositLine.discounts.length);
            expect(line.proratedUnitPrice).toBe(expected[quantity].unit);
            expect(line.proratedUnitPriceWithTax).toBe(expected[quantity].unitWithTax);
            expect(line.proratedLinePrice).toBe(expected[quantity].line);
            // The newest modification: the order of the list depends on the database
            const modification = [...(modifyOrder as any).modifications].sort(
                (a: { id: string }, b: { id: string }) =>
                    Number(b.id.replace(/\D/g, '')) - Number(a.id.replace(/\D/g, '')),
            )[0];
            expect(modification.priceChange).toBe(after.totalWithTax - previous.totalWithTax);
            expect(modification.refund.total).toBe(previous.totalWithTax - after.totalWithTax);
        }
        // Another run, for a change to the other line, leaves the deposit line as it is
        const lowered = (await prices()).lines[0];
        const { modifyOrder: raised } = await adminClient.query(modifyOrderDocument, {
            input: { dryRun: false, orderId, adjustOrderLines: [{ orderLineId: otherLineId, quantity: 3 }] },
        });
        guard.assertSuccess(raised);
        expect((await prices()).lines[0]).toEqual(lowered);
    });
});
