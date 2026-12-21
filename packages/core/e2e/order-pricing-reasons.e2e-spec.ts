/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    DefaultOrderPricingStrategy,
    LanguageCode,
    mergeConfig,
    orderPercentageDiscount,
    OrderPricingReason,
    OrderRecalculationStrategy,
} from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, ErrorResultGuard } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import {
    adminTransitionToStateDocument,
    createPromotionDocument,
    getOrderDocument,
    modifyOrderDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    addPaymentDocument,
    adjustItemQuantityDocument,
    applyCouponCodeDocument,
    getActiveOrderDocument,
    getEligibleShippingMethodsDocument,
    removeAllOrderLinesDocument,
    removeCouponCodeDocument,
    removeItemFromOrderDocument,
    setCustomerDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
    transitionToStateDocument,
    unsetShippingAddressDocument,
} from './graphql/shop-definitions';

// Every pricing call gives the OrderPricingStrategy the reason for the run
describe('Order pricing reasons', () => {
    const strategy = new DefaultOrderPricingStrategy();
    const priceOrder = strategy.priceOrder.bind(strategy);
    let reasons: OrderPricingReason[] = [];
    strategy.priceOrder = async (ctx, input) => {
        reasons.push(input.reason);
        return priceOrder(ctx, input);
    };
    // Reports the active order as stale only when a test asks for it
    let stale = false;
    const recalculationStrategy: OrderRecalculationStrategy = {
        shouldRecalculate: () => stale,
    };
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
            orderOptions: {
                orderPricingStrategy: strategy,
                orderRecalculationStrategy: recalculationStrategy,
            },
        }),
    );
    const guard: ErrorResultGuard<{ id: string; lines: Array<{ id: string }> }> = createErrorResultGuard(
        input => !!input.lines,
    );
    let orderId: string;
    let lineId: string;

    /** The reasons of the pricing runs that `action` causes. */
    async function reasonsOf(action: () => Promise<unknown>): Promise<OrderPricingReason[]> {
        reasons = [];
        await action();
        return [...new Set(reasons)];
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
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        await adminClient.query(createPromotionDocument, {
            input: {
                enabled: true,
                couponCode: 'REASONS',
                translations: [{ languageCode: LanguageCode.en, name: '10% off' }],
                conditions: [],
                actions: [
                    { code: orderPercentageDiscount.code, arguments: [{ name: 'discount', value: '10' }] },
                ],
            },
        });
        await shopClient.asAnonymousUser();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('prices cart changes with the cart reason', async () => {
        expect(
            await reasonsOf(async () => {
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: 'T_1',
                    quantity: 1,
                });
                guard.assertSuccess(addItemToOrder);
                orderId = addItemToOrder.id;
                lineId = addItemToOrder.lines[0].id;
            }),
        ).toEqual(['cart']);
        expect(
            await reasonsOf(() =>
                shopClient.query(adjustItemQuantityDocument, { orderLineId: lineId, quantity: 2 }),
            ),
        ).toEqual(['cart']);
        expect(
            await reasonsOf(() => shopClient.query(applyCouponCodeDocument, { couponCode: 'REASONS' })),
        ).toEqual(['cart']);
        expect(
            await reasonsOf(() => shopClient.query(removeCouponCodeDocument, { couponCode: 'REASONS' })),
        ).toEqual(['cart']);
        expect(
            await reasonsOf(() =>
                shopClient.query(setShippingAddressDocument, {
                    input: { streetLine1: '1 Test Street', countryCode: 'GB' },
                }),
            ),
        ).toEqual(['cart']);
        expect(await reasonsOf(() => shopClient.query(unsetShippingAddressDocument))).toEqual(['cart']);
        const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
        expect(
            await reasonsOf(() =>
                shopClient.query(setShippingMethodDocument, {
                    shippingMethods: [{ shippingMethodId: eligibleShippingMethods[0].id }],
                }),
            ),
        ).toEqual(['cart']);
    });

    it('prices a line removal and an emptied cart with the cart reason', async () => {
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_2',
            quantity: 1,
        });
        guard.assertSuccess(addItemToOrder);
        const secondLineId = addItemToOrder.lines.find(l => l.id !== lineId)!.id;
        expect(
            await reasonsOf(() =>
                shopClient.query(removeItemFromOrderDocument, { orderLineId: secondLineId }),
            ),
        ).toEqual(['cart']);
    });

    it('prices a stale active order on read with the recalculation reason', async () => {
        stale = true;
        try {
            expect(await reasonsOf(() => shopClient.query(getActiveOrderDocument))).toEqual([
                'recalculation',
            ]);
        } finally {
            stale = false;
        }
        expect(await reasonsOf(() => shopClient.query(getActiveOrderDocument))).toEqual([]);
    });

    it('prices the move to ArrangingPayment once, with the checkout reason', async () => {
        await shopClient.query(setShippingAddressDocument, {
            input: { streetLine1: '1 Test Street', countryCode: 'GB' },
        });
        await shopClient.query(setCustomerDocument, {
            input: { firstName: 'Reason', lastName: 'Test', emailAddress: 'reasons@test.com' },
        });
        expect(
            await reasonsOf(() => shopClient.query(transitionToStateDocument, { state: 'ArrangingPayment' })),
        ).toEqual(['checkout']);
        // Back in the cart, the frozen price is priced again
        expect(
            await reasonsOf(() => shopClient.query(transitionToStateDocument, { state: 'AddingItems' })),
        ).toEqual(['cart']);
        expect(
            await reasonsOf(() => shopClient.query(transitionToStateDocument, { state: 'ArrangingPayment' })),
        ).toEqual(['checkout']);
        // Adding the payment doesn't price the Order
        expect(
            await reasonsOf(async () => {
                const { addPaymentToOrder } = await shopClient.query(addPaymentDocument, {
                    input: { method: testSuccessfulPaymentMethod.code, metadata: {} },
                });
                guard.assertSuccess(addPaymentToOrder);
            }),
        ).toEqual([]);
    });

    it('prices an order modification with the modification reason', async () => {
        await adminClient.query(adminTransitionToStateDocument, { id: orderId, state: 'Modifying' });
        expect(
            await reasonsOf(() =>
                adminClient.query(modifyOrderDocument, {
                    input: {
                        dryRun: false,
                        orderId,
                        adjustOrderLines: [{ orderLineId: lineId, quantity: 3 }],
                    },
                }),
            ),
        ).toEqual(['modification']);
        const { order } = await adminClient.query(getOrderDocument, { id: orderId });
        expect(order!.lines[0].quantity).toBe(3);
    });

    it('prices removing all lines with the cart reason', async () => {
        await shopClient.asAnonymousUser();
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
        expect(await reasonsOf(() => shopClient.query(removeAllOrderLinesDocument))).toEqual(['cart']);
    });
});
