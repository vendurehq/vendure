/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    DefaultOrderPricingStrategy,
    defaultShippingCalculator,
    defaultShippingEligibilityChecker,
    Injector,
    LanguageCode,
    manualFulfillmentHandler,
    mergeConfig,
    OrderPriceResult,
    OrderPricingInput,
    OrderPricingStrategy,
    RequestContext,
    ShippingEligibilityChecker,
} from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, ErrorResultGuard } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ResultOf } from './graphql/graphql-shop';
import { createShippingMethodDocument } from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    setCustomerDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
    transitionToStateDocument,
} from './graphql/shop-definitions';

let toggledMethodEligible = true;

const toggledChecker = new ShippingEligibilityChecker({
    code: 'toggled-checker',
    description: [{ languageCode: LanguageCode.en, value: 'Eligible while a test allows it' }],
    args: {},
    check: () => toggledMethodEligible,
});

/**
 * A strategy other than DefaultOrderPricingStrategy, which reports no shipping problems.
 */
class NoShippingProblemsStrategy implements OrderPricingStrategy {
    private readonly inner = new DefaultOrderPricingStrategy();

    init(injector: Injector) {
        return this.inner.init(injector);
    }

    destroy() {
        return this.inner.destroy();
    }

    async priceOrder(ctx: RequestContext, input: OrderPricingInput): Promise<OrderPriceResult> {
        const result = await this.inner.priceOrder(ctx, input);
        return { ...result, problems: result.problems?.filter(problem => problem.shippingLineId == null) };
    }
}

// OSS-1828: the move to ArrangingPayment refuses an ineligible ShippingMethod even when the
// configured OrderPricingStrategy doesn't report it as a pricing problem
describe('Checkout with a custom OrderPricingStrategy', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            orderOptions: { orderPricingStrategy: new NoShippingProblemsStrategy() },
            shippingOptions: {
                shippingEligibilityCheckers: [defaultShippingEligibilityChecker, toggledChecker],
            },
        }),
    );
    type TransitionResult = NonNullable<ResultOf<typeof transitionToStateDocument>['transitionOrderToState']>;
    type TransitionError = Extract<TransitionResult, { transitionError: string }>;
    type CheckedOutOrder = Exclude<TransitionResult, { errorCode: string }>;
    const checkoutGuard: ErrorResultGuard<CheckedOutOrder> = createErrorResultGuard(input => !!input.lines);

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('refuses the move when the chosen ShippingMethod is no longer eligible', async () => {
        const { createShippingMethod } = await adminClient.query(createShippingMethodDocument, {
            input: {
                code: 'toggled',
                fulfillmentHandler: manualFulfillmentHandler.code,
                checker: { code: toggledChecker.code, arguments: [] },
                calculator: {
                    code: defaultShippingCalculator.code,
                    arguments: [
                        { name: 'rate', value: '500' },
                        { name: 'includesTax', value: 'auto' },
                        { name: 'taxRate', value: '0' },
                    ],
                },
                translations: [{ languageCode: LanguageCode.en, name: 'Toggled', description: '' }],
            },
        });
        await shopClient.asAnonymousUser();
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
        await shopClient.query(setCustomerDocument, {
            input: { firstName: 'Custom', lastName: 'Strategy', emailAddress: 'custom-strategy@test.com' },
        });
        await shopClient.query(setShippingAddressDocument, {
            input: { streetLine1: '1 Test Street', countryCode: 'GB' },
        });
        await shopClient.query(setShippingMethodDocument, {
            shippingMethods: [{ shippingMethodId: createShippingMethod.id }],
        });

        toggledMethodEligible = false;
        const { transitionOrderToState } = await shopClient.query(transitionToStateDocument, {
            state: 'ArrangingPayment',
        });
        checkoutGuard.assertErrorResult(transitionOrderToState);
        expect((transitionOrderToState as TransitionError).transitionError).toBe(
            'Cannot transition Order to the "ArrangingPayment" state because the selected ShippingMethod is no longer eligible',
        );

        toggledMethodEligible = true;
        const { transitionOrderToState: moved } = await shopClient.query(transitionToStateDocument, {
            state: 'ArrangingPayment',
        });
        checkoutGuard.assertSuccess(moved);
        expect(moved.state).toBe('ArrangingPayment');
    });
});
