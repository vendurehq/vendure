/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { ErrorCode } from '@vendure/common/lib/generated-shop-types';
import {
    configureDefaultOrderProcess,
    ID,
    LanguageCode,
    mergeConfig,
    minimumOrderAmount,
    Order,
    orderPercentageDiscount,
    OrderService,
    RequestContextService,
} from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, ErrorResultGuard } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { graphql } from './graphql/graphql-admin';
import {
    attemptLoginDocument,
    createPromotionDocument,
    deletePromotionDocument,
    getCustomerListDocument,
    setOrderCustomerDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    applyCouponCodeDocument,
    getActiveOrderDocument,
    getActiveOrderShippingBillingDocument,
    getEligibleShippingMethodsDocument,
    removeCouponCodeDocument,
    setBillingAddressDocument,
    setCustomerDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
    transitionToStateDocument,
    unsetBillingAddressDocument,
    unsetShippingAddressDocument,
} from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { addPaymentToOrder } from './utils/test-order-utils';

// OSS-1828: the move to ArrangingPayment prices the Order once, and the customer pays exactly that
// price. Nothing may change the price while the Order is in ArrangingPayment.
describe('An Order in ArrangingPayment', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
            // A guest Order can reach ArrangingPayment without a Customer, and get one on sign-in
            orderOptions: {
                process: [configureDefaultOrderProcess({ arrangingPaymentRequiresCustomer: false })],
            },
        }),
    );
    const guard: ErrorResultGuard<{ id: string; lines: unknown[] }> = createErrorResultGuard(
        input => !!input.lines,
    );
    const emailAddress = 'frozen-checkout@test.com';
    let orderId: string;
    let checkedOutTotal: number;
    let surchargeId: ID;

    async function expectFrozen(result: unknown) {
        expect((result as { errorCode?: string }).errorCode).toBe(ErrorCode.ORDER_MODIFICATION_ERROR);
        const { activeOrder } = await shopClient.query(getActiveOrderDocument);
        expect(activeOrder!.state).toBe('ArrangingPayment');
        expect(activeOrder!.totalWithTax).toBe(checkedOutTotal);
        expect(activeOrder!.couponCodes).toEqual(['FROZEN_A']);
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
        for (const couponCode of ['FROZEN_A', 'FROZEN_B']) {
            await adminClient.query(createPromotionDocument, {
                input: {
                    enabled: true,
                    couponCode,
                    translations: [{ languageCode: LanguageCode.en, name: couponCode }],
                    conditions: [],
                    actions: [
                        {
                            code: orderPercentageDiscount.code,
                            arguments: [{ name: 'discount', value: '10' }],
                        },
                    ],
                },
            });
        }
        await shopClient.asAnonymousUser();
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_1',
            quantity: 2,
        });
        guard.assertSuccess(addItemToOrder);
        orderId = addItemToOrder.id;
        await shopClient.query(applyCouponCodeDocument, { couponCode: 'FROZEN_A' });
        await shopClient.query(setShippingAddressDocument, {
            input: { streetLine1: '1 Frozen Street', countryCode: 'GB' },
        });
        await shopClient.query(setCustomerDocument, {
            input: { firstName: 'Frozen', lastName: 'Checkout', emailAddress },
        });
        const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
        await shopClient.query(setShippingMethodDocument, {
            shippingMethods: [{ shippingMethodId: eligibleShippingMethods[0].id }],
        });
        // A surcharge added in the cart, to check that it can't be removed in ArrangingPayment
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const withSurcharge = await server.app
            .get(OrderService)
            .addSurchargeToOrder(ctx, +orderId.replace('T_', ''), {
                description: 'Gift wrap',
                listPrice: 200,
            });
        if (!(withSurcharge instanceof Order)) {
            throw new Error('Expected the surcharge to be added');
        }
        surchargeId = withSurcharge.surcharges[0].id;
        const { transitionOrderToState } = await shopClient.query(transitionToStateDocument, {
            state: 'ArrangingPayment',
        });
        guard.assertSuccess(transitionOrderToState);
        checkedOutTotal = (transitionOrderToState as unknown as { totalWithTax: number }).totalWithTax;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('refuses a coupon code', async () => {
        const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
            couponCode: 'FROZEN_B',
        });
        await expectFrozen(applyCouponCode);
    });

    it('refuses to remove a coupon code', async () => {
        const { removeCouponCode } = await shopClient.query(removeCouponCodeDocument, {
            couponCode: 'FROZEN_A',
        });
        await expectFrozen(removeCouponCode);
    });

    it('refuses a shipping address', async () => {
        const { setOrderShippingAddress } = await shopClient.query(setShippingAddressDocument, {
            input: { streetLine1: '2 Other Street', countryCode: 'AT' },
        });
        await expectFrozen(setOrderShippingAddress);
        const { activeOrder } = await shopClient.query(getActiveOrderShippingBillingDocument);
        expect(activeOrder!.shippingAddress?.streetLine1).toBe('1 Frozen Street');
    });

    it('refuses a billing address', async () => {
        const { setOrderBillingAddress } = await shopClient.query(setBillingAddressDocument, {
            input: { streetLine1: '2 Other Street', countryCode: 'AT' },
        });
        await expectFrozen(setOrderBillingAddress);
    });

    it('refuses to unset the shipping address', async () => {
        const { unsetOrderShippingAddress } = await shopClient.query(unsetShippingAddressDocument);
        await expectFrozen(unsetOrderShippingAddress);
    });

    it('refuses to unset the billing address', async () => {
        const { unsetOrderBillingAddress } = await shopClient.query(unsetBillingAddressDocument);
        await expectFrozen(unsetOrderBillingAddress);
    });

    it('refuses another customer', async () => {
        const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
            input: { firstName: 'Someone', lastName: 'Else', emailAddress: 'someone-else@test.com' },
        });
        await expectFrozen(setCustomerForOrder);
        // Refused before the GuestCheckoutStrategy, which would have created the Customer
        const { customers } = await adminClient.query(getCustomerListDocument, {
            options: { filter: { emailAddress: { eq: 'someone-else@test.com' } } },
        });
        expect(customers.items).toEqual([]);
    });

    it('accepts the same customer again', async () => {
        const { setCustomerForOrder } = await shopClient.query(setCustomerDocument, {
            input: { firstName: 'Frozen', lastName: 'Checkout', emailAddress },
        });
        guard.assertSuccess(setCustomerForOrder);
    });

    it('refuses a surcharge', async () => {
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const orderService = server.app.get(OrderService);
        const internalOrderId = +orderId.replace('T_', '');
        const result = await orderService.addSurchargeToOrder(ctx, internalOrderId, {
            description: 'Payment fee',
            listPrice: 300,
        });
        expect(result instanceof Order).toBe(false);
        await expectFrozen(result);
    });

    it('refuses to remove a surcharge', async () => {
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const result = await server.app
            .get(OrderService)
            .removeSurchargeFromOrder(ctx, +orderId.replace('T_', ''), surchargeId);
        expect(result instanceof Order).toBe(false);
        await expectFrozen(result);
    });

    it(
        'refuses an address from the draft order mutations',
        assertThrowsWithMessage(
            () =>
                adminClient.query(setShippingAddressForDraftOrderDocument, {
                    orderId,
                    input: { streetLine1: '3 Admin Street', countryCode: 'AT' },
                }),
            'The Order cannot be changed in the "ArrangingPayment" state',
        ),
    );

    it(
        'refuses another customer from setOrderCustomer',
        assertThrowsWithMessage(
            () =>
                adminClient.query(setOrderCustomerDocument, {
                    input: { orderId, customerId: 'T_1' },
                }),
            'The Order cannot be changed in the "ArrangingPayment" state',
        ),
    );

    it('takes the changes again after going back to AddingItems', async () => {
        const { transitionOrderToState } = await shopClient.query(transitionToStateDocument, {
            state: 'AddingItems',
        });
        guard.assertSuccess(transitionOrderToState);
        const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
            couponCode: 'FROZEN_B',
        });
        guard.assertSuccess(applyCouponCode);
        expect((applyCouponCode as unknown as { couponCodes: string[] }).couponCodes).toEqual([
            'FROZEN_A',
            'FROZEN_B',
        ]);
    });

    it('pays exactly the price of the checkout', async () => {
        const { transitionOrderToState } = await shopClient.query(transitionToStateDocument, {
            state: 'ArrangingPayment',
        });
        guard.assertSuccess(transitionOrderToState);
        const total = (transitionOrderToState as unknown as { totalWithTax: number }).totalWithTax;
        const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
        expect(order.state).toBe('PaymentSettled');
        expect(order.totalWithTax).toBe(total);
        expect(order.payments![0].amount).toBe(total);
    });

    // A guest Order gets its Customer on sign-in, which prices a cart again for the new Customer
    it('keeps the price of a guest Order when its customer signs in', async () => {
        await shopClient.asAnonymousUser();
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
        await shopClient.query(setShippingAddressDocument, {
            input: { streetLine1: '4 Guest Street', countryCode: 'GB' },
        });
        const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
        await shopClient.query(setShippingMethodDocument, {
            shippingMethods: [{ shippingMethodId: eligibleShippingMethods[0].id }],
        });
        const { transitionOrderToState } = await shopClient.query(transitionToStateDocument, {
            state: 'ArrangingPayment',
        });
        guard.assertSuccess(transitionOrderToState);
        const frozenTotal = (transitionOrderToState as unknown as { totalWithTax: number }).totalWithTax;

        // A promotion that any new pricing run would apply
        const { createPromotion } = await adminClient.query(createPromotionDocument, {
            input: {
                enabled: true,
                translations: [{ languageCode: LanguageCode.en, name: 'Sign-in discount' }],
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
                    { code: orderPercentageDiscount.code, arguments: [{ name: 'discount', value: '50' }] },
                ],
            },
        });
        const promotionId = (createPromotion as unknown as { id: string }).id;
        expect(promotionId).toBeDefined();
        try {
            const { customers } = await adminClient.query(getCustomerListDocument, {
                options: { take: 1 },
            });
            // Signs in on the guest session, which merges the guest Order (asUserWithCredentials
            // would sign out first, and leave the guest Order behind)
            await shopClient.query(attemptLoginDocument, {
                username: customers.items[0].emailAddress,
                password: 'test',
            });
            const { activeOrder } = await shopClient.query(getActiveOrderDocument);
            expect(activeOrder!.state).toBe('ArrangingPayment');
            expect(activeOrder!.customer?.user?.identifier).toBe(customers.items[0].emailAddress);
            expect(activeOrder!.totalWithTax).toBe(frozenTotal);

            // Back in the cart, the Order is priced again
            const { transitionOrderToState: back } = await shopClient.query(transitionToStateDocument, {
                state: 'AddingItems',
            });
            guard.assertSuccess(back);
            expect((back as unknown as { totalWithTax: number }).totalWithTax).toBeLessThan(frozenTotal);
        } finally {
            await adminClient.query(deletePromotionDocument, { id: promotionId });
        }
    });
});

const setShippingAddressForDraftOrderDocument = graphql(`
    mutation SetFrozenDraftOrderShippingAddress($orderId: ID!, $input: CreateAddressInput!) {
        setDraftOrderShippingAddress(orderId: $orderId, input: $input) {
            id
        }
    }
`);
