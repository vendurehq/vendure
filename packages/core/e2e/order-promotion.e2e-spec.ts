/* eslint-disable @typescript-eslint/no-non-null-assertion */
import {
    AdjustmentType,
    CurrencyCode,
    ErrorCode,
    HistoryEntryType,
    LanguageCode,
} from '@vendure/common/lib/generated-types';
import { omit } from '@vendure/common/lib/omit';
import { pick } from '@vendure/common/lib/pick';
import {
    buyXGetYFreeAction,
    buyXGetYFreeCondition,
    containsProducts,
    customerGroup,
    defaultShippingCalculator,
    defaultShippingEligibilityChecker,
    discountOnItemWithFacets,
    hasFacetValues,
    manualFulfillmentHandler,
    mergeConfig,
    minimumOrderAmount,
    orderPercentageDiscount,
    productsPercentageDiscount,
    Promotion,
    TransactionalConnection,
} from '@vendure/core';
import {
    createErrorResultGuard,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
    ErrorResultGuard,
    SimpleGraphQLClient,
} from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';
import { freeShipping } from '../src/config/promotion/actions/free-shipping-action';
import { orderFixedDiscount } from '../src/config/promotion/actions/order-fixed-discount-action';
import { orderLineFixedDiscount } from '../src/config/promotion/actions/order-line-fixed-discount-action';
import { InMemoryCacheStrategy } from '../src/config/system/in-memory-cache-strategy';

import { TestMoneyStrategy } from './fixtures/test-money-strategy';
import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { getTaxCategoryListDocument } from './graphql/admin-definitions';
import { channelFragment, promotionFragment } from './graphql/fragments-admin';
import { graphql as adminGraphql, FragmentOf, ResultOf, VariablesOf } from './graphql/graphql-admin';
import {
    assignProductToChannelDocument,
    assignPromotionsToChannelDocument,
    cancelOrderDocument,
    createChannelDocument,
    createCustomerGroupDocument,
    createPromotionDocument,
    createShippingMethodDocument,
    deletePromotionDocument,
    getFacetListDocument,
    getProductsWithVariantPricesDocument,
    getPromotionDocument,
    removeCustomersFromGroupDocument,
    updateProductVariantsDocument,
    updatePromotionDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    adjustItemQuantityDocument,
    applyCouponCodeDocument,
    getActiveOrderDocument,
    getOrderPromotionsByCodeDocument,
    removeCouponCodeDocument,
    removeItemFromOrderDocument,
    setCustomerDocument,
    setShippingMethodDocument,
    testOrderFragment,
    testOrderWithPaymentsFragment,
    updatedOrderFragment,
} from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { addPaymentToOrder, proceedToArrangingPayment } from './utils/test-order-utils';

/**
 * Counts reads of the FacetValueChecker entries in the shared cache. With a distributed
 * cache strategy each of these reads is one database query or one network round trip.
 */
class FacetValueCacheReadCounter extends InMemoryCacheStrategy {
    reads = 0;

    get(key: string) {
        if (key.startsWith('FacetValueChecker.')) {
            this.reads++;
        }
        return super.get(key);
    }
}

describe('Promotions applied to Orders', () => {
    const facetValueCacheReadCounter = new FacetValueCacheReadCounter();
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            dbConnectionOptions: { logging: true },
            systemOptions: {
                cacheStrategy: facetValueCacheReadCounter,
            },
            paymentOptions: {
                paymentMethodHandlers: [testSuccessfulPaymentMethod],
            },
            entityOptions: {
                moneyStrategy: new TestMoneyStrategy(),
            },
        }),
    );

    const freeOrderAction = {
        code: orderPercentageDiscount.code,
        arguments: [{ name: 'discount', value: '100' }],
    };
    const minOrderAmountCondition = (min: number) => ({
        code: minimumOrderAmount.code,
        arguments: [
            { name: 'amount', value: min.toString() },
            { name: 'taxInclusive', value: 'true' },
        ],
    });

    type OrderSuccessResult = FragmentOf<typeof updatedOrderFragment> | FragmentOf<typeof testOrderFragment>;
    const orderResultGuard: ErrorResultGuard<OrderSuccessResult> = createErrorResultGuard(
        input => !!input.lines,
    );
    type ApplyCouponSuccessResult = Exclude<
        ResultOf<typeof applyCouponCodeDocument>['applyCouponCode'],
        { errorCode: string }
    >;
    const applyCouponResultGuard: ErrorResultGuard<ApplyCouponSuccessResult> = createErrorResultGuard(
        input => !!input.lines,
    );

    type PromotionFragment = FragmentOf<typeof promotionFragment>;
    type ChannelFragment = FragmentOf<typeof channelFragment>;
    type ProductVariant = ResultOf<
        typeof getProductsWithVariantPricesDocument
    >['products']['items'][number]['variants'][number];
    type CreatePromotionInput = VariablesOf<typeof createPromotionDocument>['input'];

    let products: ResultOf<typeof getProductsWithVariantPricesDocument>['products']['items'];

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
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-promotions.csv'),
            customerCount: 2,
        });
        await adminClient.asSuperAdmin();

        await getProducts();
        await createGlobalPromotions();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('coupon codes', () => {
        const TEST_COUPON_CODE = 'TESTCOUPON';
        const EXPIRED_COUPON_CODE = 'EXPIRED';
        let promoFreeWithCoupon: PromotionFragment;
        let promoFreeWithExpiredCoupon: PromotionFragment;

        beforeAll(async () => {
            promoFreeWithCoupon = await createPromotion({
                enabled: true,
                name: 'Free with test coupon',
                couponCode: TEST_COUPON_CODE,
                conditions: [],
                actions: [freeOrderAction],
            });
            promoFreeWithExpiredCoupon = await createPromotion({
                enabled: true,
                name: 'Expired coupon',
                endsAt: new Date(2010, 0, 0).toISOString(),
                couponCode: EXPIRED_COUPON_CODE,
                conditions: [],
                actions: [freeOrderAction],
            });

            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-5000').id,
                quantity: 1,
            });
        });

        afterAll(async () => {
            await deletePromotion(promoFreeWithCoupon.id);
            await deletePromotion(promoFreeWithExpiredCoupon.id);
        });

        it('applyCouponCode returns error result when code is nonexistant', async () => {
            const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                couponCode: 'bad code',
            });
            applyCouponResultGuard.assertErrorResult(applyCouponCode);
            expect(applyCouponCode.message).toBe('Coupon code "bad code" is not valid');
            expect(applyCouponCode.errorCode).toBe(ErrorCode.COUPON_CODE_INVALID_ERROR);
        });

        it('applyCouponCode returns error when code is expired', async () => {
            const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                couponCode: EXPIRED_COUPON_CODE,
            });
            applyCouponResultGuard.assertErrorResult(applyCouponCode);
            expect(applyCouponCode.message).toBe(`Coupon code "${EXPIRED_COUPON_CODE}" has expired`);
            expect(applyCouponCode.errorCode).toBe(ErrorCode.COUPON_CODE_EXPIRED_ERROR);
        });

        it('coupon code application is case-insensitive', async () => {
            const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                couponCode: TEST_COUPON_CODE.toLowerCase(),
            });
            orderResultGuard.assertSuccess(applyCouponCode);
            // The canonical coupon code from the promotion should be stored
            expect(applyCouponCode.couponCodes).toEqual([TEST_COUPON_CODE]);
            expect(applyCouponCode.discounts.length).toBe(1);
            expect(applyCouponCode.discounts[0].description).toBe('Free with test coupon');
            expect(applyCouponCode.totalWithTax).toBe(0);
        });

        it('removes a coupon code with different casing than it was applied', async () => {
            // Re-apply with lowercase
            const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                couponCode: TEST_COUPON_CODE.toLowerCase(),
            });
            orderResultGuard.assertSuccess(applyCouponCode);
            expect(applyCouponCode.couponCodes).toEqual([TEST_COUPON_CODE]);

            // #4364 — remove using different casing than how it was applied
            const { removeCouponCode } = await shopClient.query(removeCouponCodeDocument, {
                couponCode: TEST_COUPON_CODE.toLowerCase(),
            });
            expect(removeCouponCode!.couponCodes).toEqual([]);
            expect(removeCouponCode!.discounts.length).toBe(0);
        });

        // #4364 — applying the same coupon code with different casings should not create duplicates
        it('de-duplicates coupon codes case-insensitively', async () => {
            // Apply with uppercase (canonical form)
            const { applyCouponCode: first } = await shopClient.query(applyCouponCodeDocument, {
                couponCode: TEST_COUPON_CODE,
            });
            orderResultGuard.assertSuccess(first);
            expect(first.couponCodes).toEqual([TEST_COUPON_CODE]);

            // Apply again with lowercase — should not duplicate
            const { applyCouponCode: second } = await shopClient.query(applyCouponCodeDocument, {
                couponCode: TEST_COUPON_CODE.toLowerCase(),
            });
            orderResultGuard.assertSuccess(second);
            expect(second.couponCodes).toEqual([TEST_COUPON_CODE]);
            expect(second.couponCodes.length).toBe(1);

            // Clean up
            await shopClient.query(removeCouponCodeDocument, {
                couponCode: TEST_COUPON_CODE,
            });
        });

        it('applies a valid coupon code', async () => {
            const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                couponCode: TEST_COUPON_CODE,
            });
            orderResultGuard.assertSuccess(applyCouponCode);
            expect(applyCouponCode.couponCodes).toEqual([TEST_COUPON_CODE]);
            expect(applyCouponCode.discounts.length).toBe(1);
            expect(applyCouponCode.discounts[0].description).toBe('Free with test coupon');
            expect(applyCouponCode.totalWithTax).toBe(0);
        });

        it('order history records application', async () => {
            const { activeOrder } = await shopClient.query(getActiveOrderDocument);

            expect(activeOrder!.history.items.map(i => omit(i, ['id']))).toEqual([
                {
                    type: HistoryEntryType.ORDER_STATE_TRANSITION,
                    data: {
                        from: 'Created',
                        to: 'AddingItems',
                    },
                },
                // From "coupon code application is case-insensitive" test
                {
                    type: HistoryEntryType.ORDER_COUPON_APPLIED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                        promotionId: 'T_3',
                    },
                },
                // From "removes a coupon code with different casing" test
                {
                    type: HistoryEntryType.ORDER_COUPON_REMOVED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                    },
                },
                // From "de-duplicates coupon codes case-insensitively" test
                {
                    type: HistoryEntryType.ORDER_COUPON_APPLIED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                        promotionId: 'T_3',
                    },
                },
                {
                    type: HistoryEntryType.ORDER_COUPON_REMOVED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                    },
                },
                // From "applies a valid coupon code" test
                {
                    type: HistoryEntryType.ORDER_COUPON_APPLIED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                        promotionId: 'T_3',
                    },
                },
            ]);
        });

        it('de-duplicates existing codes', async () => {
            const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                couponCode: TEST_COUPON_CODE,
            });
            orderResultGuard.assertSuccess(applyCouponCode);
            expect(applyCouponCode.couponCodes).toEqual([TEST_COUPON_CODE]);
        });

        it('removes a coupon code', async () => {
            const { removeCouponCode } = await shopClient.query(removeCouponCodeDocument, {
                couponCode: TEST_COUPON_CODE,
            });

            expect(removeCouponCode!.discounts.length).toBe(0);
            expect(removeCouponCode!.totalWithTax).toBe(6000);
        });

        // https://github.com/vendurehq/vendure/issues/649
        it('discounts array cleared after coupon code removed', async () => {
            const { activeOrder } = await shopClient.query(getActiveOrderDocument);

            expect(activeOrder?.discounts).toEqual([]);
        });

        it('order history records removal', async () => {
            const { activeOrder } = await shopClient.query(getActiveOrderDocument);

            expect(activeOrder!.history.items.map(i => omit(i, ['id']))).toEqual([
                {
                    type: HistoryEntryType.ORDER_STATE_TRANSITION,
                    data: {
                        from: 'Created',
                        to: 'AddingItems',
                    },
                },
                // From "coupon code application is case-insensitive" test
                {
                    type: HistoryEntryType.ORDER_COUPON_APPLIED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                        promotionId: 'T_3',
                    },
                },
                // From "removes a coupon code with different casing" test
                {
                    type: HistoryEntryType.ORDER_COUPON_REMOVED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                    },
                },
                // From "de-duplicates coupon codes case-insensitively" test
                {
                    type: HistoryEntryType.ORDER_COUPON_APPLIED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                        promotionId: 'T_3',
                    },
                },
                {
                    type: HistoryEntryType.ORDER_COUPON_REMOVED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                    },
                },
                // From "applies a valid coupon code" test
                {
                    type: HistoryEntryType.ORDER_COUPON_APPLIED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                        promotionId: 'T_3',
                    },
                },
                // From "removes a coupon code" test
                {
                    type: HistoryEntryType.ORDER_COUPON_REMOVED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                    },
                },
            ]);
        });

        it('does not record removal of coupon code that was not added', async () => {
            const { removeCouponCode } = await shopClient.query(removeCouponCodeDocument, {
                couponCode: 'NOT_THERE',
            });

            // History should be unchanged from previous test — no new entry
            // for the failed removal of 'NOT_THERE'
            expect(removeCouponCode!.history.items.map(i => omit(i, ['id']))).toEqual([
                {
                    type: HistoryEntryType.ORDER_STATE_TRANSITION,
                    data: {
                        from: 'Created',
                        to: 'AddingItems',
                    },
                },
                {
                    type: HistoryEntryType.ORDER_COUPON_APPLIED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                        promotionId: 'T_3',
                    },
                },
                {
                    type: HistoryEntryType.ORDER_COUPON_REMOVED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                    },
                },
                {
                    type: HistoryEntryType.ORDER_COUPON_APPLIED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                        promotionId: 'T_3',
                    },
                },
                {
                    type: HistoryEntryType.ORDER_COUPON_REMOVED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                    },
                },
                {
                    type: HistoryEntryType.ORDER_COUPON_APPLIED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                        promotionId: 'T_3',
                    },
                },
                {
                    type: HistoryEntryType.ORDER_COUPON_REMOVED,
                    data: {
                        couponCode: TEST_COUPON_CODE,
                    },
                },
            ]);
        });

        describe('coupon codes in other channels', () => {
            const OTHER_CHANNEL_TOKEN = 'other-channel';
            const OTHER_CHANNEL_COUPON_CODE = 'OTHER_CHANNEL_CODE';

            beforeAll(async () => {
                await adminClient.query(createChannelDocument, {
                    input: {
                        code: 'other-channel',
                        defaultCurrencyCode: CurrencyCode.GBP,
                        pricesIncludeTax: false,
                        defaultTaxZoneId: 'T_1',
                        defaultShippingZoneId: 'T_1',
                        defaultLanguageCode: LanguageCode.en,
                        token: OTHER_CHANNEL_TOKEN,
                    },
                });

                await createPromotion({
                    enabled: true,
                    name: 'Other Channel Promo',
                    couponCode: OTHER_CHANNEL_COUPON_CODE,
                    conditions: [],
                    actions: [freeOrderAction],
                });
            });

            afterAll(() => {
                shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            });

            // https://github.com/vendurehq/vendure/issues/1692
            it('does not allow a couponCode from another channel', async () => {
                shopClient.setChannelToken(OTHER_CHANNEL_TOKEN);
                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: OTHER_CHANNEL_COUPON_CODE,
                });
                applyCouponResultGuard.assertErrorResult(applyCouponCode);
                expect(applyCouponCode.errorCode).toEqual('COUPON_CODE_INVALID_ERROR');
            });
        });
    });

    describe('default PromotionConditions', () => {
        beforeEach(async () => {
            await shopClient.asAnonymousUser();
        });

        it('minimumOrderAmount', async () => {
            const promotion = await createPromotion({
                enabled: true,
                name: 'Free if order total greater than 100',
                conditions: [minOrderAmountCondition(10000)],
                actions: [freeOrderAction],
            });
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-5000').id,
                quantity: 1,
            });
            orderResultGuard.assertSuccess(addItemToOrder);
            expect(addItemToOrder.totalWithTax).toBe(6000);
            expect(addItemToOrder.discounts.length).toBe(0);

            const { adjustOrderLine } = await shopClient.query(adjustItemQuantityDocument, {
                orderLineId: addItemToOrder.lines[0].id,
                quantity: 2,
            });
            orderResultGuard.assertSuccess(adjustOrderLine);
            expect(adjustOrderLine.totalWithTax).toBe(0);
            expect(adjustOrderLine.discounts[0].description).toBe('Free if order total greater than 100');
            expect(adjustOrderLine.discounts[0].amountWithTax).toBe(-12000);

            await deletePromotion(promotion.id);
        });

        it('atLeastNWithFacets', async () => {
            const { facets } = await adminClient.query(getFacetListDocument);
            const saleFacetValue = facets.items[0].values[0];
            const promotion = await createPromotion({
                enabled: true,
                name: 'Free if order contains 2 items with Sale facet value',
                conditions: [
                    {
                        code: hasFacetValues.code,
                        arguments: [
                            { name: 'minimum', value: '2' },
                            { name: 'facets', value: `["${saleFacetValue.id}"]` },
                        ],
                    },
                ],
                actions: [freeOrderAction],
            });

            const { addItemToOrder: res1 } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-sale-100').id,
                quantity: 1,
            });
            orderResultGuard.assertSuccess(res1);
            expect(res1.totalWithTax).toBe(120);
            expect(res1.discounts.length).toBe(0);

            const { addItemToOrder: res2 } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-sale-1000').id,
                quantity: 1,
            });
            orderResultGuard.assertSuccess(res2);
            expect(res2.totalWithTax).toBe(0);
            expect(res2.discounts.length).toBe(1);
            expect(res2.totalWithTax).toBe(0);
            expect(res2.discounts[0].description).toBe(
                'Free if order contains 2 items with Sale facet value',
            );
            expect(res2.discounts[0].amountWithTax).toBe(-1320);

            await deletePromotion(promotion.id);
        });

        it('containsProducts', async () => {
            const item5000 = getVariantBySlug('item-5000')!;
            const item1000 = getVariantBySlug('item-1000')!;
            const promotion = await createPromotion({
                enabled: true,
                name: 'Free if buying 3 or more offer products',
                conditions: [
                    {
                        code: containsProducts.code,
                        arguments: [
                            { name: 'minimum', value: '3' },
                            {
                                name: 'productVariantIds',
                                value: JSON.stringify([item5000.id, item1000.id]),
                            },
                        ],
                    },
                ],
                actions: [freeOrderAction],
            });
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: item5000.id,
                quantity: 1,
            });
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: item1000.id,
                quantity: 1,
            });
            orderResultGuard.assertSuccess(addItemToOrder);
            expect(addItemToOrder.totalWithTax).toBe(7200);
            expect(addItemToOrder.discounts.length).toBe(0);

            const { adjustOrderLine } = await shopClient.query(adjustItemQuantityDocument, {
                orderLineId: addItemToOrder.lines.find(l => l.productVariant.id === item5000.id)!.id,
                quantity: 2,
            });
            orderResultGuard.assertSuccess(adjustOrderLine);
            expect(adjustOrderLine.total).toBe(0);
            expect(adjustOrderLine.discounts[0].description).toBe('Free if buying 3 or more offer products');
            expect(adjustOrderLine.discounts[0].amountWithTax).toBe(-13200);

            await deletePromotion(promotion.id);
        });

        // #4889 — minimum of 0 must not create an unconditional discount
        it('containsProducts does not apply when minimum is 0', async () => {
            const item5000 = getVariantBySlug('item-5000')!;
            const promotion = await createPromotion({
                enabled: true,
                name: 'Contains products, minimum 0',
                conditions: [
                    {
                        code: containsProducts.code,
                        arguments: [
                            { name: 'minimum', value: '0' },
                            { name: 'productVariantIds', value: JSON.stringify([item5000.id]) },
                        ],
                    },
                ],
                actions: [freeOrderAction],
            });
            // add an item that is NOT in productVariantIds
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-1000').id,
                quantity: 1,
            });
            orderResultGuard.assertSuccess(addItemToOrder);
            expect(addItemToOrder.discounts.length).toBe(0);
            await deletePromotion(promotion.id);
        });

        // #4889 — same guard for the facet-based condition
        it('atLeastNWithFacets does not apply when minimum is 0', async () => {
            const { facets } = await adminClient.query(getFacetListDocument);
            const saleFacetValue = facets.items[0].values[0];
            const promotion = await createPromotion({
                enabled: true,
                name: 'Facets, minimum 0',
                conditions: [
                    {
                        code: hasFacetValues.code,
                        arguments: [
                            { name: 'minimum', value: '0' },
                            { name: 'facets', value: `["${saleFacetValue.id}"]` },
                        ],
                    },
                ],
                actions: [freeOrderAction],
            });
            // add an item WITHOUT the Sale facet
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-1000').id,
                quantity: 1,
            });
            orderResultGuard.assertSuccess(addItemToOrder);
            expect(addItemToOrder.discounts.length).toBe(0);
            await deletePromotion(promotion.id);
        });

        // #5867 — facet promotions should read each variant's facet values once per request
        it('atLeastNWithFacets with discountOnItemWithFacets reads each variant once per request', async () => {
            const { facets } = await adminClient.query(getFacetListDocument);
            const saleFacetValue = facets.items[0].values[0];
            const promotion = await createPromotion({
                enabled: true,
                name: '50% off sale items when ordering 2 sale items',
                conditions: [
                    {
                        code: hasFacetValues.code,
                        arguments: [
                            { name: 'minimum', value: '2' },
                            { name: 'facets', value: `["${saleFacetValue.id}"]` },
                        ],
                    },
                ],
                actions: [
                    {
                        code: discountOnItemWithFacets.code,
                        arguments: [
                            { name: 'discount', value: '50' },
                            { name: 'facets', value: `["${saleFacetValue.id}"]` },
                        ],
                    },
                ],
            });
            const slugs = ['item-100', 'item-1000', 'item-5000', 'item-sale-1000', 'item-sale-100'] as const;
            let saleLineId = '';
            for (const slug of slugs) {
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug(slug).id,
                    quantity: 1,
                });
                orderResultGuard.assertSuccess(addItemToOrder);
                saleLineId = addItemToOrder.lines.find(
                    l => l.productVariant.id === getVariantBySlug('item-sale-100').id,
                )?.id as string;
            }

            facetValueCacheReadCounter.reads = 0;
            const { adjustOrderLine } = await shopClient.query(adjustItemQuantityDocument, {
                orderLineId: saleLineId,
                quantity: 2,
            });
            const reads = facetValueCacheReadCounter.reads;
            await deletePromotion(promotion.id);

            orderResultGuard.assertSuccess(adjustOrderLine);
            const discountBySlug = Object.fromEntries(
                slugs.map(slug => {
                    const line = adjustOrderLine.lines.find(
                        l => l.productVariant.id === getVariantBySlug(slug).id,
                    );
                    return [slug, line?.discounts.reduce((total, d) => total + d.amount, 0)];
                }),
            );
            expect(discountBySlug).toEqual({
                'item-100': 0,
                'item-1000': 0,
                'item-5000': 0,
                'item-sale-1000': -500,
                'item-sale-100': -100,
            });
            expect(adjustOrderLine.total).toBe(6700);
            // One shared cache read per distinct variant in the order
            expect(reads).toBeGreaterThan(0);
            expect(reads).toBeLessThanOrEqual(slugs.length);
        });

        it('customerGroup', async () => {
            const { createCustomerGroup } = await adminClient.query(createCustomerGroupDocument, {
                input: { name: 'Test Group', customerIds: ['T_1'] },
            });

            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');

            const promotion = await createPromotion({
                enabled: true,
                name: 'Free for group members',
                conditions: [
                    {
                        code: customerGroup.code,
                        arguments: [{ name: 'customerGroupId', value: createCustomerGroup.id }],
                    },
                ],
                actions: [freeOrderAction],
            });

            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-5000').id,
                quantity: 1,
            });
            orderResultGuard.assertSuccess(addItemToOrder);
            expect(addItemToOrder.totalWithTax).toBe(0);
            expect(addItemToOrder.discounts.length).toBe(1);
            expect(addItemToOrder.discounts[0].description).toBe('Free for group members');
            expect(addItemToOrder.discounts[0].amountWithTax).toBe(-6000);

            await adminClient.query(removeCustomersFromGroupDocument, {
                groupId: createCustomerGroup.id,
                customerIds: ['T_1'],
            });

            const { adjustOrderLine } = await shopClient.query(adjustItemQuantityDocument, {
                orderLineId: addItemToOrder.lines[0].id,
                quantity: 2,
            });
            orderResultGuard.assertSuccess(adjustOrderLine);
            expect(adjustOrderLine.totalWithTax).toBe(12000);
            expect(adjustOrderLine.discounts.length).toBe(0);

            await deletePromotion(promotion.id);
        });

        // https://github.com/vendurehq/vendure/issues/4856
        // A read → save round-trip (what the dashboard does on any edit) must not
        // corrupt the customerGroupId. Before the fix, encode re-quoted the id
        // (`'T_1'` → `'"T_1"'`), which then mis-decoded on the way back in and
        // silently cleared the customer group. The single-create `customerGroup`
        // test above never exercises this read → re-encode → save path where the
        // corruption occurs, so this guards the round-trip explicitly.
        it('customerGroup id survives a read-back → re-save round-trip', async () => {
            const { createCustomerGroup } = await adminClient.query(createCustomerGroupDocument, {
                input: { name: 'Round-trip Group', customerIds: ['T_1'] },
            });

            const promotion = await createPromotion({
                enabled: true,
                name: 'Round-trip promotion',
                conditions: [
                    {
                        code: customerGroup.code,
                        arguments: [{ name: 'customerGroupId', value: createCustomerGroup.id }],
                    },
                ],
                actions: [freeOrderAction],
            });

            // Read the promotion back — this encodes the condition args for the client.
            const { promotion: readBack } = await adminClient.query(getPromotionDocument, {
                id: promotion.id,
            });
            const encodedGroupId = readBack!.conditions[0].args.find(
                a => a.name === 'customerGroupId',
            )?.value;
            // Encode must emit the raw id, not a re-quoted `'"T_1"'`.
            expect(encodedGroupId).toBe(createCustomerGroup.id);

            // Save it again unchanged, exactly as the dashboard does on edit.
            const { updatePromotion } = await adminClient.query(updatePromotionDocument, {
                input: {
                    id: promotion.id,
                    conditions: readBack!.conditions.map(c => ({
                        code: c.code,
                        arguments: c.args.map(a => ({ name: a.name, value: a.value })),
                    })),
                },
            });
            const savedGroupId = (updatePromotion as PromotionFragment).conditions[0].args.find(
                a => a.name === 'customerGroupId',
            )?.value;
            // After the round-trip the id is still the original group, not a corrupted
            // `-1` (AutoIncrement) or a quote-accumulated value.
            expect(savedGroupId).toBe(createCustomerGroup.id);

            await adminClient.query(removeCustomersFromGroupDocument, {
                groupId: createCustomerGroup.id,
                customerIds: ['T_1'],
            });
            await deletePromotion(promotion.id);
        });
    });

    describe('default PromotionActions', () => {
        const TAX_INCLUDED_CHANNEL_TOKEN = 'tax_included_channel';
        let taxIncludedChannel: ChannelFragment;

        beforeAll(async () => {
            // Create a channel where the prices include tax, so we can ensure
            // that PromotionActions are working as expected when taxes are included
            const { createChannel } = await adminClient.query(createChannelDocument, {
                input: {
                    code: 'tax-included-channel',
                    defaultCurrencyCode: CurrencyCode.GBP,
                    pricesIncludeTax: true,
                    defaultTaxZoneId: 'T_1',
                    defaultShippingZoneId: 'T_1',
                    defaultLanguageCode: LanguageCode.en,
                    token: TAX_INCLUDED_CHANNEL_TOKEN,
                },
            });
            taxIncludedChannel = createChannel as ChannelFragment;
            await adminClient.query(assignProductToChannelDocument, {
                input: {
                    channelId: taxIncludedChannel.id,
                    priceFactor: 1,
                    productIds: products.map(p => p.id),
                },
            });
        });

        beforeEach(async () => {
            await shopClient.asAnonymousUser();
        });

        async function assignPromotionToTaxIncludedChannel(promotionId: string | string[]) {
            await adminClient.query(assignPromotionsToChannelDocument, {
                input: {
                    promotionIds: Array.isArray(promotionId) ? promotionId : [promotionId],
                    channelId: taxIncludedChannel.id,
                },
            });
        }

        describe('orderPercentageDiscount', () => {
            const couponCode = '50%_off_order';
            let promotion: PromotionFragment;

            beforeAll(async () => {
                promotion = await createPromotion({
                    enabled: true,
                    name: '20% discount on order',
                    couponCode,
                    conditions: [],
                    actions: [
                        {
                            code: orderPercentageDiscount.code,
                            arguments: [{ name: 'discount', value: '20' }],
                        },
                    ],
                });
                await assignPromotionToTaxIncludedChannel(promotion.id);
            });

            afterAll(async () => {
                await deletePromotion(promotion.id);
            });

            it('prices exclude tax', async () => {
                shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-5000').id,
                    quantity: 1,
                });
                orderResultGuard.assertSuccess(addItemToOrder);
                expect(addItemToOrder.totalWithTax).toBe(6000);
                expect(addItemToOrder.discounts.length).toBe(0);

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode,
                });
                orderResultGuard.assertSuccess(applyCouponCode);
                expect(applyCouponCode.discounts.length).toBe(1);
                expect(applyCouponCode.discounts[0].description).toBe('20% discount on order');
                expect(applyCouponCode.totalWithTax).toBe(4800);
            });

            it('prices include tax', async () => {
                shopClient.setChannelToken(TAX_INCLUDED_CHANNEL_TOKEN);
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-5000').id,
                    quantity: 1,
                });
                orderResultGuard.assertSuccess(addItemToOrder);
                expect(addItemToOrder.totalWithTax).toBe(6000);
                expect(addItemToOrder.discounts.length).toBe(0);

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode,
                });
                orderResultGuard.assertSuccess(applyCouponCode);
                expect(applyCouponCode.discounts.length).toBe(1);
                expect(applyCouponCode.discounts[0].description).toBe('20% discount on order');
                expect(applyCouponCode.totalWithTax).toBe(4800);
            });

            // https://github.com/vendurehq/vendure/issues/1773
            it('decimal percentage', async () => {
                const decimalPercentageCouponCode = 'DPCC';
                await createPromotion({
                    enabled: true,
                    name: '10.5% discount on order',
                    couponCode: decimalPercentageCouponCode,
                    conditions: [],
                    actions: [
                        {
                            code: orderPercentageDiscount.code,
                            arguments: [{ name: 'discount', value: '10.5' }],
                        },
                    ],
                });
                shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-5000').id,
                    quantity: 1,
                });
                orderResultGuard.assertSuccess(addItemToOrder);
                expect(addItemToOrder.totalWithTax).toBe(6000);
                expect(addItemToOrder.discounts.length).toBe(0);

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: decimalPercentageCouponCode,
                });
                orderResultGuard.assertSuccess(applyCouponCode);
                expect(applyCouponCode.discounts.length).toBe(1);
                expect(applyCouponCode.discounts[0].description).toBe('10.5% discount on order');
                expect(applyCouponCode.totalWithTax).toBe(5370);
            });
        });

        describe('orderFixedDiscount', () => {
            const couponCode = '10_off_order';
            let promotion: PromotionFragment;

            beforeAll(async () => {
                promotion = await createPromotion({
                    enabled: true,
                    name: '$10 discount on order',
                    couponCode,
                    conditions: [],
                    actions: [
                        {
                            code: orderFixedDiscount.code,
                            arguments: [{ name: 'discount', value: '1000' }],
                        },
                    ],
                });
                await assignPromotionToTaxIncludedChannel(promotion.id);
            });

            afterAll(async () => {
                await deletePromotion(promotion.id);
                shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            });

            it('prices exclude tax', async () => {
                shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-5000').id,
                    quantity: 1,
                });
                orderResultGuard.assertSuccess(addItemToOrder);
                expect(addItemToOrder.total).toBe(5000);
                expect(addItemToOrder.totalWithTax).toBe(6000);
                expect(addItemToOrder.discounts.length).toBe(0);

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode,
                });
                orderResultGuard.assertSuccess(applyCouponCode);
                expect(applyCouponCode.discounts.length).toBe(1);
                expect(applyCouponCode.discounts[0].description).toBe('$10 discount on order');
                expect(applyCouponCode.total).toBe(4000);
                expect(applyCouponCode.totalWithTax).toBe(4800);
            });

            it('prices include tax', async () => {
                shopClient.setChannelToken(TAX_INCLUDED_CHANNEL_TOKEN);
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-5000').id,
                    quantity: 1,
                });
                orderResultGuard.assertSuccess(addItemToOrder);
                expect(addItemToOrder.totalWithTax).toBe(6000);
                expect(addItemToOrder.discounts.length).toBe(0);

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode,
                });
                orderResultGuard.assertSuccess(applyCouponCode);
                expect(applyCouponCode.discounts.length).toBe(1);
                expect(applyCouponCode.discounts[0].description).toBe('$10 discount on order');
                expect(applyCouponCode.totalWithTax).toBe(5000);
            });

            it('does not result in negative total when shipping is included', async () => {
                shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-100').id,
                    quantity: 1,
                });
                orderResultGuard.assertSuccess(addItemToOrder);
                expect(addItemToOrder.totalWithTax).toBe(120);
                expect(addItemToOrder.discounts.length).toBe(0);

                const { setOrderShippingMethod } = await shopClient.query(setShippingMethodDocument, {
                    id: ['T_1'],
                });
                orderResultGuard.assertSuccess(setOrderShippingMethod);
                expect(setOrderShippingMethod.totalWithTax).toBe(620);

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode,
                });
                orderResultGuard.assertSuccess(applyCouponCode);
                expect(applyCouponCode.discounts.length).toBe(1);
                expect(applyCouponCode.discounts[0].description).toBe('$10 discount on order');
                expect(applyCouponCode.subTotalWithTax).toBe(0);
                expect(applyCouponCode.totalWithTax).toBe(500); // shipping price
            });
        });

        // OSS-1830 — a line takes no more of an order discount than its price, and the other
        // lines take the rest, so the whole discount is placed
        describe('orderFixedDiscount larger than a line can take', () => {
            const couponCode = 'capped_share';
            let promotion: PromotionFragment;
            let standardTaxCategoryId: string;

            beforeAll(async () => {
                // item-1000 at 20% (1200 with tax) and item-sale-1000 at 0% (1000): the default
                // weights are the prices with tax, so the first line is asked for more than its
                // net 1000 when the discount is close to the net subtotal of 2000
                const { taxCategories } = await adminClient.query(getTaxCategoryListDocument);
                standardTaxCategoryId = taxCategories.items.find(c => c.name === 'Standard Tax')!.id;
                const zeroTaxCategoryId = taxCategories.items.find(c => c.name === 'Zero Tax')!.id;
                await adminClient.query(updateProductVariantsDocument, {
                    input: [{ id: getVariantBySlug('item-sale-1000').id, taxCategoryId: zeroTaxCategoryId }],
                });
                promotion = await createPromotion({
                    enabled: true,
                    name: 'Capped share',
                    couponCode,
                    conditions: [],
                    actions: [
                        { code: orderFixedDiscount.code, arguments: [{ name: 'discount', value: '1900' }] },
                    ],
                });
            });

            afterAll(async () => {
                await deletePromotion(promotion.id);
                await adminClient.query(updateProductVariantsDocument, {
                    input: [
                        { id: getVariantBySlug('item-sale-1000').id, taxCategoryId: standardTaxCategoryId },
                    ],
                });
            });

            async function orderWithBothLines(discount: number) {
                await adminClient.query(updatePromotionDocument, {
                    input: {
                        id: promotion.id,
                        actions: [
                            {
                                code: orderFixedDiscount.code,
                                arguments: [{ name: 'discount', value: String(discount) }],
                            },
                        ],
                    },
                });
                shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-1000').id,
                    quantity: 1,
                });
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-sale-1000').id,
                    quantity: 1,
                });
                orderResultGuard.assertSuccess(addItemToOrder);
                expect(addItemToOrder.total).toBe(2000);
                expect(addItemToOrder.totalWithTax).toBe(2200);

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, { couponCode });
                orderResultGuard.assertSuccess(applyCouponCode);
                return applyCouponCode;
            }

            function proratedLinePrices(order: {
                lines: Array<{ productVariant: { id: string }; proratedUnitPriceWithTax: number }>;
            }) {
                return (['item-1000', 'item-sale-1000'] as const).map(
                    slug =>
                        order.lines.find(l => l.productVariant.id === getVariantBySlug(slug).id)!
                            .proratedUnitPriceWithTax,
                );
            }

            it('gives the other line what a line cannot take', async () => {
                // Asked 1036 of 1900, the first line takes its 1000; the 36 go to the second line
                const order = await orderWithBothLines(1900);
                expect(order.discounts.map(d => d.amount)).toEqual([-1900]);
                expect(proratedLinePrices(order)).toEqual([0, 100]);
                expect(order.total).toBe(100);
                expect(order.totalWithTax).toBe(100);
            });

            it('places a discount equal to the subtotal in full', async () => {
                const order = await orderWithBothLines(2000);
                expect(order.discounts.map(d => d.amount)).toEqual([-2000]);
                expect(proratedLinePrices(order)).toEqual([0, 0]);
                expect(order.total).toBe(0);
                expect(order.totalWithTax).toBe(0);
            });
        });

        describe('orderLineFixedDiscount', () => {
            const couponCode = '1000_off_order_line';
            let promotion: PromotionFragment;

            beforeAll(async () => {
                promotion = await createPromotion({
                    enabled: true,
                    name: '$1000 discount on order line',
                    couponCode,
                    conditions: [],
                    actions: [
                        {
                            code: orderLineFixedDiscount.code,
                            arguments: [{ name: 'discount', value: '1000' }],
                        },
                    ],
                });
            });

            afterAll(async () => {
                await deletePromotion(promotion.id);
            });

            it('prices exclude tax', async () => {
                await shopClient.asAnonymousUser();
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-1000').id,
                    quantity: 3,
                });
                orderResultGuard.assertSuccess(addItemToOrder);
                expect(addItemToOrder.discounts.length).toBe(0);
                expect(addItemToOrder.lines[0].discounts.length).toBe(0);
                expect(addItemToOrder.total).toBe(3000);
                expect(addItemToOrder.totalWithTax).toBe(3600);

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.total).toBe(2000);
                expect(applyCouponCode.totalWithTax).toBe(2400);
                expect(applyCouponCode.lines[0].discounts.length).toBe(1);
            });
        });

        describe('discountOnItemWithFacets', () => {
            const couponCode = '50%_off_sale_items';
            let promotion: PromotionFragment;

            function getItemSale1Line<
                T extends Array<
                    | FragmentOf<typeof updatedOrderFragment>['lines'][number]
                    | FragmentOf<typeof testOrderFragment>['lines'][number]
                >,
            >(lines: T): T[number] {
                return lines.find(l => l.productVariant.id === getVariantBySlug('item-sale-100').id)!;
            }

            beforeAll(async () => {
                const { facets } = await adminClient.query(getFacetListDocument);
                const saleFacetValue = facets.items[0].values[0];
                promotion = await createPromotion({
                    enabled: true,
                    name: '50% off sale items',
                    couponCode,
                    conditions: [],
                    actions: [
                        {
                            code: discountOnItemWithFacets.code,
                            arguments: [
                                { name: 'discount', value: '50' },
                                { name: 'facets', value: `["${saleFacetValue.id}"]` },
                            ],
                        },
                    ],
                });
                await assignPromotionToTaxIncludedChannel(promotion.id);
            });

            afterAll(async () => {
                await deletePromotion(promotion.id);
                shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            });

            it('prices exclude tax', async () => {
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-1000').id,
                    quantity: 1,
                });
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-sale-1000').id,
                    quantity: 1,
                });
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-sale-100').id,
                    quantity: 2,
                });

                orderResultGuard.assertSuccess(addItemToOrder);
                expect(addItemToOrder.discounts.length).toBe(0);
                expect(getItemSale1Line(addItemToOrder.lines).discounts.length).toBe(0);
                expect(addItemToOrder.total).toBe(2200);
                expect(addItemToOrder.totalWithTax).toBe(2640);

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.total).toBe(1600);
                expect(applyCouponCode.totalWithTax).toBe(1920);
                expect(getItemSale1Line(applyCouponCode.lines).discounts.length).toBe(1); // 1x promotion

                const { removeCouponCode } = await shopClient.query(removeCouponCodeDocument, {
                    couponCode,
                });

                expect(getItemSale1Line(removeCouponCode!.lines).discounts.length).toBe(0);
                expect(removeCouponCode!.total).toBe(2200);
                expect(removeCouponCode!.totalWithTax).toBe(2640);

                const { activeOrder } = await shopClient.query(getActiveOrderDocument);
                expect(getItemSale1Line(activeOrder!.lines).discounts.length).toBe(0);
                expect(activeOrder!.total).toBe(2200);
                expect(activeOrder!.totalWithTax).toBe(2640);
            });

            it('prices include tax', async () => {
                shopClient.setChannelToken(TAX_INCLUDED_CHANNEL_TOKEN);
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-1000').id,
                    quantity: 1,
                });
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-sale-1000').id,
                    quantity: 1,
                });
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-sale-100').id,
                    quantity: 2,
                });

                orderResultGuard.assertSuccess(addItemToOrder);
                expect(addItemToOrder.discounts.length).toBe(0);
                expect(getItemSale1Line(addItemToOrder.lines).discounts.length).toBe(0);
                expect(addItemToOrder.total).toBe(2200);
                expect(addItemToOrder.totalWithTax).toBe(2640);

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.total).toBe(1600);
                expect(applyCouponCode.totalWithTax).toBe(1920);
                expect(getItemSale1Line(applyCouponCode.lines).discounts.length).toBe(1); // 1x promotion

                const { removeCouponCode } = await shopClient.query(removeCouponCodeDocument, {
                    couponCode,
                });

                expect(getItemSale1Line(removeCouponCode!.lines).discounts.length).toBe(0);
                expect(removeCouponCode!.total).toBe(2200);
                expect(removeCouponCode!.totalWithTax).toBe(2640);

                const { activeOrder } = await shopClient.query(getActiveOrderDocument);
                expect(getItemSale1Line(activeOrder!.lines).discounts.length).toBe(0);
                expect(activeOrder!.total).toBe(2200);
                expect(activeOrder!.totalWithTax).toBe(2640);
            });
        });

        describe('productsPercentageDiscount', () => {
            const couponCode = '50%_off_product';
            let promotion: PromotionFragment;

            beforeAll(async () => {
                promotion = await createPromotion({
                    enabled: true,
                    name: '50% off product',
                    couponCode,
                    conditions: [],
                    actions: [
                        {
                            code: productsPercentageDiscount.code,
                            arguments: [
                                { name: 'discount', value: '50' },
                                {
                                    name: 'productVariantIds',
                                    value: `["${getVariantBySlug('item-5000').id}"]`,
                                },
                            ],
                        },
                    ],
                });
                await assignPromotionToTaxIncludedChannel(promotion.id);
            });

            afterAll(async () => {
                await deletePromotion(promotion.id);
                shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            });

            it('prices exclude tax', async () => {
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-5000').id,
                    quantity: 1,
                });
                orderResultGuard.assertSuccess(addItemToOrder);
                expect(addItemToOrder.discounts.length).toBe(0);
                expect(addItemToOrder.lines[0].discounts.length).toBe(0);
                expect(addItemToOrder.total).toBe(5000);
                expect(addItemToOrder.totalWithTax).toBe(6000);

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.total).toBe(2500);
                expect(applyCouponCode.totalWithTax).toBe(3000);
                expect(applyCouponCode.lines[0].discounts.length).toBe(1); // 1x promotion
            });

            it('prices include tax', async () => {
                shopClient.setChannelToken(TAX_INCLUDED_CHANNEL_TOKEN);
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-5000').id,
                    quantity: 1,
                });
                orderResultGuard.assertSuccess(addItemToOrder);
                expect(addItemToOrder.discounts.length).toBe(0);
                expect(addItemToOrder.lines[0].discounts.length).toBe(0);
                expect(addItemToOrder.total).toBe(5000);
                expect(addItemToOrder.totalWithTax).toBe(6000);

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.total).toBe(2500);
                expect(applyCouponCode.totalWithTax).toBe(3000);
                expect(applyCouponCode.lines[0].discounts.length).toBe(1); // 1x promotion
            });
        });

        describe('freeShipping', () => {
            const couponCode = 'FREE_SHIPPING';
            let promotion: PromotionFragment;

            // The test shipping method needs to be created in each Channel, since ShippingMethods
            // are ChannelAware
            async function createTestShippingMethod(channelToken: string) {
                adminClient.setChannelToken(channelToken);
                const result = await adminClient.query(createShippingMethodDocument, {
                    input: {
                        code: 'test-method',
                        fulfillmentHandler: manualFulfillmentHandler.code,
                        checker: {
                            code: defaultShippingEligibilityChecker.code,
                            arguments: [
                                {
                                    name: 'orderMinimum',
                                    value: '0',
                                },
                            ],
                        },
                        calculator: {
                            code: defaultShippingCalculator.code,
                            arguments: [
                                { name: 'rate', value: '345' },
                                { name: 'includesTax', value: 'auto' },
                                { name: 'taxRate', value: '20' },
                            ],
                        },
                        translations: [
                            { languageCode: LanguageCode.en, name: 'test method', description: '' },
                        ],
                    },
                });
                adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                return result.createShippingMethod;
            }

            beforeAll(async () => {
                promotion = await createPromotion({
                    enabled: true,
                    name: 'Free shipping',
                    couponCode,
                    conditions: [],
                    actions: [
                        {
                            code: freeShipping.code,
                            arguments: [],
                        },
                    ],
                });
                await assignPromotionToTaxIncludedChannel(promotion.id);
            });

            afterAll(async () => {
                await deletePromotion(promotion.id);
                shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            });

            it('prices exclude tax', async () => {
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-5000').id,
                    quantity: 1,
                });
                const method = await createTestShippingMethod(E2E_DEFAULT_CHANNEL_TOKEN);
                const { setOrderShippingMethod } = await shopClient.query(setShippingMethodDocument, {
                    id: [method.id],
                });
                orderResultGuard.assertSuccess(setOrderShippingMethod);
                expect(setOrderShippingMethod.discounts).toEqual([]);
                expect(setOrderShippingMethod.shipping).toBe(345);
                expect(setOrderShippingMethod.shippingWithTax).toBe(414);
                expect(setOrderShippingMethod.total).toBe(5345);
                expect(setOrderShippingMethod.totalWithTax).toBe(6414);

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.discounts.length).toBe(1);
                expect(applyCouponCode.discounts[0].description).toBe('Free shipping');
                expect(applyCouponCode.shipping).toBe(0);
                expect(applyCouponCode.shippingWithTax).toBe(0);
                expect(applyCouponCode.total).toBe(5000);
                expect(applyCouponCode.totalWithTax).toBe(6000);
            });

            it('prices include tax', async () => {
                shopClient.setChannelToken(TAX_INCLUDED_CHANNEL_TOKEN);
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-5000').id,
                    quantity: 1,
                });
                const method = await createTestShippingMethod(TAX_INCLUDED_CHANNEL_TOKEN);
                const { setOrderShippingMethod } = await shopClient.query(setShippingMethodDocument, {
                    id: [method.id],
                });
                orderResultGuard.assertSuccess(setOrderShippingMethod);
                expect(setOrderShippingMethod.discounts).toEqual([]);
                expect(setOrderShippingMethod.shipping).toBe(288);
                expect(setOrderShippingMethod.shippingWithTax).toBe(345);
                expect(setOrderShippingMethod.total).toBe(5288);
                expect(setOrderShippingMethod.totalWithTax).toBe(6345);

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.discounts.length).toBe(1);
                expect(applyCouponCode.discounts[0].description).toBe('Free shipping');
                expect(applyCouponCode.shipping).toBe(0);
                expect(applyCouponCode.shippingWithTax).toBe(0);
                expect(applyCouponCode.total).toBe(5000);
                expect(applyCouponCode.totalWithTax).toBe(6000);
            });

            // https://github.com/vendurehq/vendure/pull/1150
            it('shipping discounts get correctly removed', async () => {
                shopClient.setChannelToken(TAX_INCLUDED_CHANNEL_TOKEN);
                const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-5000').id,
                    quantity: 1,
                });
                const method = await createTestShippingMethod(TAX_INCLUDED_CHANNEL_TOKEN);
                const { setOrderShippingMethod } = await shopClient.query(setShippingMethodDocument, {
                    id: [method.id],
                });
                orderResultGuard.assertSuccess(setOrderShippingMethod);
                expect(setOrderShippingMethod.discounts).toEqual([]);
                expect(setOrderShippingMethod.shippingWithTax).toBe(345);

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.discounts.length).toBe(1);
                expect(applyCouponCode.discounts[0].description).toBe('Free shipping');
                expect(applyCouponCode.shippingWithTax).toBe(0);

                const { removeCouponCode } = await shopClient.query(removeCouponCodeDocument, {
                    couponCode,
                });

                orderResultGuard.assertSuccess(removeCouponCode);
                expect(removeCouponCode.discounts).toEqual([]);
                expect(removeCouponCode.shippingWithTax).toBe(345);
            });
        });

        describe('multiple promotions simultaneously', () => {
            const saleItem50pcOffCoupon = 'CODE1';
            const order15pcOffCoupon = 'CODE2';
            let promotion1: PromotionFragment;
            let promotion2: PromotionFragment;

            beforeAll(async () => {
                const { facets } = await adminClient.query(getFacetListDocument);
                const saleFacetValue = facets.items[0].values[0];
                promotion1 = await createPromotion({
                    enabled: true,
                    name: 'item promo',
                    couponCode: saleItem50pcOffCoupon,
                    conditions: [],
                    actions: [
                        {
                            code: discountOnItemWithFacets.code,
                            arguments: [
                                { name: 'discount', value: '50' },
                                { name: 'facets', value: `["${saleFacetValue.id}"]` },
                            ],
                        },
                    ],
                });
                promotion2 = await createPromotion({
                    enabled: true,
                    name: 'order promo',
                    couponCode: order15pcOffCoupon,
                    conditions: [],
                    actions: [
                        {
                            code: orderPercentageDiscount.code,
                            arguments: [{ name: 'discount', value: '15' }],
                        },
                    ],
                });
                await assignPromotionToTaxIncludedChannel([promotion1.id, promotion2.id]);
            });

            afterAll(async () => {
                await deletePromotion(promotion1.id);
                await deletePromotion(promotion2.id);
                shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            });

            it('prices exclude tax', async () => {
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-sale-1000').id,
                    quantity: 2,
                });
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-5000').id,
                    quantity: 1,
                });

                // Apply the OrderItem-level promo
                const { applyCouponCode: apply1 } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: saleItem50pcOffCoupon,
                });
                orderResultGuard.assertSuccess(apply1);
                const saleItemLine = apply1.lines.find(
                    l => l.productVariant.id === getVariantBySlug('item-sale-1000').id,
                )!;
                expect(saleItemLine.discounts.length).toBe(1); // 1x promotion
                expect(
                    saleItemLine.discounts.find(a => a.type === AdjustmentType.PROMOTION)?.description,
                ).toBe('item promo');
                expect(apply1.discounts.length).toBe(1);
                expect(apply1.total).toBe(6000);
                expect(apply1.totalWithTax).toBe(7200);

                // Apply the Order-level promo
                const { applyCouponCode: apply2 } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: order15pcOffCoupon,
                });
                orderResultGuard.assertSuccess(apply2);

                expect(apply2.discounts.map(d => d.description).sort()).toEqual([
                    'item promo',
                    'order promo',
                ]);
                expect(apply2.total).toBe(5100);
                expect(apply2.totalWithTax).toBe(6120);
            });

            it('prices include tax', async () => {
                shopClient.setChannelToken(TAX_INCLUDED_CHANNEL_TOKEN);
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-sale-1000').id,
                    quantity: 2,
                });
                await shopClient.query(addItemToOrderDocument, {
                    productVariantId: getVariantBySlug('item-5000').id,
                    quantity: 1,
                });

                // Apply the OrderItem-level promo
                const { applyCouponCode: apply1 } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: saleItem50pcOffCoupon,
                });
                orderResultGuard.assertSuccess(apply1);
                const saleItemLine = apply1.lines.find(
                    l => l.productVariant.id === getVariantBySlug('item-sale-1000').id,
                )!;
                expect(saleItemLine.discounts.length).toBe(1); // 1x promotion
                expect(
                    saleItemLine.discounts.find(a => a.type === AdjustmentType.PROMOTION)?.description,
                ).toBe('item promo');
                expect(apply1.discounts.length).toBe(1);
                expect(apply1.total).toBe(6000);
                expect(apply1.totalWithTax).toBe(7200);

                // Apply the Order-level promo
                const { applyCouponCode: apply2 } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: order15pcOffCoupon,
                });
                orderResultGuard.assertSuccess(apply2);

                expect(apply2.discounts.map(d => d.description).sort()).toEqual([
                    'item promo',
                    'order promo',
                ]);
                expect(apply2.total).toBe(5100);
                expect(apply2.totalWithTax).toBe(6120);
            });
        });
    });

    describe('per-customer usage limit', () => {
        const TEST_COUPON_CODE = 'TESTCOUPON';
        const orderGuard: ErrorResultGuard<FragmentOf<typeof testOrderWithPaymentsFragment>> =
            createErrorResultGuard(input => !!input.lines);
        let promoWithUsageLimit: PromotionFragment;

        beforeAll(async () => {
            promoWithUsageLimit = await createPromotion({
                enabled: true,
                name: 'Free with test coupon',
                couponCode: TEST_COUPON_CODE,
                perCustomerUsageLimit: 1,
                conditions: [],
                actions: [freeOrderAction],
            });
        });

        afterAll(async () => {
            await deletePromotion(promoWithUsageLimit.id);
        });

        async function createNewActiveOrder() {
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-5000').id,
                quantity: 1,
            });
            return addItemToOrder;
        }

        describe('guest customer', () => {
            const GUEST_EMAIL_ADDRESS = 'guest@test.com';
            let orderCode: string;

            function addGuestCustomerToOrder() {
                return shopClient.query(setCustomerDocument, {
                    input: {
                        emailAddress: GUEST_EMAIL_ADDRESS,
                        firstName: 'Guest',
                        lastName: 'Customer',
                    },
                });
            }

            it('allows initial usage', async () => {
                await shopClient.asAnonymousUser();
                await createNewActiveOrder();
                await addGuestCustomerToOrder();

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: TEST_COUPON_CODE,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.totalWithTax).toBe(0);
                expect(applyCouponCode.couponCodes).toEqual([TEST_COUPON_CODE]);

                await proceedToArrangingPayment(shopClient);
                const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
                orderGuard.assertSuccess(order);

                expect(order.state).toBe('PaymentSettled');
                expect(order.active).toBe(false);
                orderCode = order.code;
            });

            it('adds Promotions to Order once payment arranged', async () => {
                const { orderByCode } = await shopClient.query(getOrderPromotionsByCodeDocument, {
                    code: orderCode,
                });
                expect(orderByCode!.promotions.map(pick(['name']))).toEqual([
                    { name: 'Free with test coupon' },
                ]);
            });

            it('returns error result when usage exceeds limit', async () => {
                await shopClient.asAnonymousUser();
                await createNewActiveOrder();
                await addGuestCustomerToOrder();

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: TEST_COUPON_CODE,
                });
                applyCouponResultGuard.assertErrorResult(applyCouponCode);

                expect(applyCouponCode.message).toEqual(
                    'Coupon code cannot be used more than once per customer',
                );
            });

            it('removes couponCode from order when adding customer after code applied', async () => {
                await shopClient.asAnonymousUser();
                await createNewActiveOrder();

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: TEST_COUPON_CODE,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.totalWithTax).toBe(0);
                expect(applyCouponCode.couponCodes).toEqual([TEST_COUPON_CODE]);

                await addGuestCustomerToOrder();

                const { activeOrder } = await shopClient.query(getActiveOrderDocument);
                expect(activeOrder!.couponCodes).toEqual([]);
                expect(activeOrder!.totalWithTax).toBe(6000);
            });

            it('does not remove valid couponCode when setting guest customer', async () => {
                await shopClient.asAnonymousUser();
                await createNewActiveOrder();

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: TEST_COUPON_CODE,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.totalWithTax).toBe(0);
                expect(applyCouponCode.couponCodes).toEqual([TEST_COUPON_CODE]);

                await shopClient.query(setCustomerDocument, {
                    input: {
                        emailAddress: 'new-guest@test.com',
                        firstName: 'New Guest',
                        lastName: 'Customer',
                    },
                });

                const { activeOrder } = await shopClient.query(getActiveOrderDocument);
                orderResultGuard.assertSuccess(activeOrder);
                expect(activeOrder.couponCodes).toEqual([TEST_COUPON_CODE]);
                expect(applyCouponCode.totalWithTax).toBe(0);
            });
        });

        describe('signed-in customer', () => {
            function logInAsRegisteredCustomer() {
                return shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            }

            let orderId: string;

            it('allows initial usage', async () => {
                await logInAsRegisteredCustomer();
                await createNewActiveOrder();
                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: TEST_COUPON_CODE,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.totalWithTax).toBe(0);
                expect(applyCouponCode.couponCodes).toEqual([TEST_COUPON_CODE]);

                await proceedToArrangingPayment(shopClient);
                const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
                orderGuard.assertSuccess(order);
                orderId = order.id;

                expect(order.state).toBe('PaymentSettled');
                expect(order.active).toBe(false);
            });

            it('returns error result when usage exceeds limit', async () => {
                await logInAsRegisteredCustomer();
                await createNewActiveOrder();
                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: TEST_COUPON_CODE,
                });
                applyCouponResultGuard.assertErrorResult(applyCouponCode);
                expect(applyCouponCode.message).toEqual(
                    'Coupon code cannot be used more than once per customer',
                );
                expect(applyCouponCode.errorCode).toBe(ErrorCode.COUPON_CODE_LIMIT_ERROR);
            });

            it('removes couponCode from order when logging in after code applied', async () => {
                await shopClient.asAnonymousUser();
                await createNewActiveOrder();
                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: TEST_COUPON_CODE,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.couponCodes).toEqual([TEST_COUPON_CODE]);
                expect(applyCouponCode.totalWithTax).toBe(0);

                await logInAsRegisteredCustomer();

                const { activeOrder } = await shopClient.query(getActiveOrderDocument);
                expect(activeOrder!.totalWithTax).toBe(6000);
                expect(activeOrder!.couponCodes).toEqual([]);
            });

            // https://github.com/vendurehq/vendure/issues/1466
            it('cancelled orders do not count against usage limit', async () => {
                const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                    input: {
                        orderId,
                        cancelShipping: true,
                        reason: 'request',
                    },
                });
                orderResultGuard.assertSuccess(cancelOrder);
                expect(cancelOrder.state).toBe('Cancelled');
                // Review of #6151, H1: the cancellation keeps the order's promotions
                const { order: cancelled } = await adminClient.query(orderPromotionsDocument, {
                    id: orderId,
                });
                expect(cancelled?.promotions.map(p => p.id)).toEqual([promoWithUsageLimit.id]);

                await logInAsRegisteredCustomer();
                await createNewActiveOrder();
                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: TEST_COUPON_CODE,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.totalWithTax).toBe(0);
                expect(applyCouponCode.couponCodes).toEqual([TEST_COUPON_CODE]);
            });
        });
    });

    describe('usage limit', () => {
        const TEST_COUPON_CODE = 'TESTCOUPON';
        const orderGuard: ErrorResultGuard<FragmentOf<typeof testOrderWithPaymentsFragment>> =
            createErrorResultGuard(input => !!input.lines);
        let promoWithUsageLimit: PromotionFragment;

        async function createNewActiveOrder() {
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-5000').id,
                quantity: 1,
            });
            return addItemToOrder;
        }

        describe('guest customer', () => {
            const GUEST_EMAIL_ADDRESS = 'guest@test.com';
            let orderCode: string;

            beforeAll(async () => {
                promoWithUsageLimit = await createPromotion({
                    enabled: true,
                    name: 'Free with test coupon',
                    couponCode: TEST_COUPON_CODE,
                    usageLimit: 1,
                    conditions: [],
                    actions: [freeOrderAction],
                });
            });

            afterAll(async () => {
                await deletePromotion(promoWithUsageLimit.id);
            });

            function addGuestCustomerToOrder() {
                return shopClient.query(setCustomerDocument, {
                    input: {
                        emailAddress: GUEST_EMAIL_ADDRESS,
                        firstName: 'Guest',
                        lastName: 'Customer',
                    },
                });
            }

            it('allows initial usage', async () => {
                await shopClient.asAnonymousUser();
                await createNewActiveOrder();
                await addGuestCustomerToOrder();

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: TEST_COUPON_CODE,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.totalWithTax).toBe(0);
                expect(applyCouponCode.couponCodes).toEqual([TEST_COUPON_CODE]);

                await proceedToArrangingPayment(shopClient);
                const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
                orderGuard.assertSuccess(order);

                expect(order.state).toBe('PaymentSettled');
                expect(order.active).toBe(false);
                orderCode = order.code;
            });

            it('adds Promotions to Order once payment arranged', async () => {
                const { orderByCode } = await shopClient.query(getOrderPromotionsByCodeDocument, {
                    code: orderCode,
                });
                expect(orderByCode!.promotions.map(pick(['name']))).toEqual([
                    { name: 'Free with test coupon' },
                ]);
            });

            it('returns error result when usage exceeds limit', async () => {
                await shopClient.asAnonymousUser();
                await createNewActiveOrder();
                await addGuestCustomerToOrder();

                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: TEST_COUPON_CODE,
                });
                applyCouponResultGuard.assertErrorResult(applyCouponCode);

                expect(applyCouponCode.message).toEqual(
                    'Coupon code cannot be used more than once per customer',
                );
            });
        });

        describe('signed-in customer', () => {
            beforeAll(async () => {
                promoWithUsageLimit = await createPromotion({
                    enabled: true,
                    name: 'Free with test coupon',
                    couponCode: TEST_COUPON_CODE,
                    usageLimit: 1,
                    conditions: [],
                    actions: [freeOrderAction],
                });
            });

            afterAll(async () => {
                await deletePromotion(promoWithUsageLimit.id);
            });

            function logInAsRegisteredCustomer() {
                return shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            }

            let orderId: string;

            it('allows initial usage', async () => {
                await logInAsRegisteredCustomer();
                await createNewActiveOrder();
                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: TEST_COUPON_CODE,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.totalWithTax).toBe(0);
                expect(applyCouponCode.couponCodes).toEqual([TEST_COUPON_CODE]);

                await proceedToArrangingPayment(shopClient);
                const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
                orderGuard.assertSuccess(order);
                orderId = order.id;

                expect(order.state).toBe('PaymentSettled');
                expect(order.active).toBe(false);
            });

            it('returns error result when usage exceeds limit', async () => {
                await logInAsRegisteredCustomer();
                await createNewActiveOrder();
                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: TEST_COUPON_CODE,
                });
                applyCouponResultGuard.assertErrorResult(applyCouponCode);
                expect(applyCouponCode.message).toEqual(
                    'Coupon code cannot be used more than once per customer',
                );
                expect(applyCouponCode.errorCode).toBe(ErrorCode.COUPON_CODE_LIMIT_ERROR);
            });

            // https://github.com/vendurehq/vendure/issues/1466
            it('cancelled orders do not count against usage limit', async () => {
                const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                    input: {
                        orderId,
                        cancelShipping: true,
                        reason: 'request',
                    },
                });
                orderResultGuard.assertSuccess(cancelOrder);
                expect(cancelOrder.state).toBe('Cancelled');
                // Review of #6151, H1: the cancellation keeps the order's promotions
                const { order: cancelled } = await adminClient.query(orderPromotionsDocument, {
                    id: orderId,
                });
                expect(cancelled?.promotions.map(p => p.id)).toEqual([promoWithUsageLimit.id]);

                await logInAsRegisteredCustomer();
                await createNewActiveOrder();
                const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                    couponCode: TEST_COUPON_CODE,
                });
                orderResultGuard.assertSuccess(applyCouponCode);

                expect(applyCouponCode.totalWithTax).toBe(0);
                expect(applyCouponCode.couponCodes).toEqual([TEST_COUPON_CODE]);
            });
        });

        // https://github.com/vendurehq/vendure/pull/4660
        describe('concurrent usage (race condition)', () => {
            const RACE_COUPON_CODE = 'RACE_TEST';
            const CONCURRENT_ATTEMPTS = 3;

            beforeAll(async () => {
                promoWithUsageLimit = await createPromotion({
                    enabled: true,
                    name: 'Race condition test coupon',
                    couponCode: RACE_COUPON_CODE,
                    usageLimit: 1,
                    conditions: [],
                    actions: [freeOrderAction],
                });
            });

            afterAll(async () => {
                await deletePromotion(promoWithUsageLimit.id);
            });

            // Pessimistic locking only works on real databases (Postgres, MySQL).
            // SQLite/sql.js does not support SELECT ... FOR UPDATE.
            it.skipIf(!process.env.DB || process.env.DB === 'sqljs')(
                'prevents concurrent coupon code usage beyond the limit',
                async () => {
                    const config = testConfig();
                    const shopApiUrl = `http://localhost:${String(config.apiOptions.port)}/${String(config.apiOptions.shopApiPath)}`;

                    // Set up N independent clients, each with their own order in
                    // ArrangingPayment state with the coupon applied. The setup is
                    // intentionally split into three phases so that all N orders end
                    // up co-holding the same usage-limited coupon — the precondition
                    // the pessimistic lock is designed to handle. If we instead
                    // transitioned each order to ArrangingPayment before the next
                    // client called applyCouponCode, the count check inside
                    // validateCouponCode would already see the previous order in
                    // ArrangingPayment and reject every coupon application after
                    // the first, so only one order would ever reach payment with
                    // the coupon and the lock would never be exercised.
                    const clients: SimpleGraphQLClient[] = [];

                    // Phase 1: each client adds an item and applies the coupon
                    // while still in AddingItems. No order is in ArrangingPayment
                    // yet, so countPromotionUsages returns 0 each time and every
                    // applyCouponCode call succeeds.
                    for (let i = 0; i < CONCURRENT_ATTEMPTS; i++) {
                        const client = new SimpleGraphQLClient(config, shopApiUrl);
                        await client.asAnonymousUser();
                        await client.query(addItemToOrderDocument, {
                            productVariantId: getVariantBySlug('item-5000').id,
                            quantity: 1,
                        });
                        const { applyCouponCode } = await client.query(applyCouponCodeDocument, {
                            couponCode: RACE_COUPON_CODE,
                        });
                        orderResultGuard.assertSuccess(applyCouponCode);
                        expect(applyCouponCode.couponCodes).toContain(RACE_COUPON_CODE);
                        await client.query(setCustomerDocument, {
                            input: {
                                emailAddress: `race-${i}@test.com`,
                                firstName: 'Race',
                                lastName: `Test ${i}`,
                            },
                        });
                        clients.push(client);
                    }

                    // Phase 2: transition every order to ArrangingPayment. The state
                    // machine does not re-run validateCouponCode, so transitions all
                    // succeed even though the per-promotion usage count is now > 1.
                    for (const client of clients) {
                        await proceedToArrangingPayment(client);
                    }

                    // Capture the pre-payment total from one client. All clients have
                    // identical setup (same item, same coupon, same shipping method),
                    // so this is the value `previousTotalWithTax` should equal in any
                    // CouponRemovedDuringCheckoutError returned below. With freeOrderAction
                    // applied, this is shipping cost only — the discount zeros the
                    // line subtotal but does not zero shipping.
                    const { activeOrder: preOrder } = await clients[0].query(getActiveOrderDocument);
                    const expectedPreviousTotal = preOrder!.totalWithTax;
                    const expectedCurrencyCode = preOrder!.currencyCode;

                    // Fire concurrent addPaymentToOrder from all clients simultaneously.
                    // The pessimistic lock serializes these so only one order can "claim"
                    // the coupon at a time. Contenders that have their coupon stripped
                    // by revalidation receive a CouponRemovedDuringCheckoutError instead
                    // of being silently charged the new (higher) total — see the
                    // explanatory comment in OrderService.addPaymentToOrder.
                    // The helper is typed to return only the Order, but the runtime result can also be an error.
                    const results: unknown[] = await Promise.all(
                        clients.map(client => addPaymentToOrder(client, testSuccessfulPaymentMethod)),
                    );

                    // Discriminate by __typename rather than duck-typing on field shape:
                    // a future schema change that, say, adds errorCode-shaped fields to
                    // Order would silently break a duck-typed filter.
                    const orderResults = results.filter((r: any) => r.__typename === 'Order') as Array<{
                        couponCodes: string[];
                        totalWithTax: number;
                    }>;
                    const errorResults = results.filter(
                        (r: any) => r.__typename === 'CouponRemovedDuringCheckoutError',
                    ) as Array<{
                        __typename: 'CouponRemovedDuringCheckoutError';
                        errorCode: string;
                        message: string;
                        removedCouponCodes: string[];
                        previousTotalWithTax: number;
                        newTotalWithTax: number;
                        currencyCode: string;
                    }>;

                    // Sanity: every result should be classifiable as one or the other.
                    expect(orderResults.length + errorResults.length).toBe(CONCURRENT_ATTEMPTS);

                    // Exactly one winner on every database. Each non-locking SELECT sees the
                    // latest committed data (READ COMMITTED, which Vendure also uses on MySQL
                    // and MariaDB), so the last lock holder observes count = 0 and keeps the
                    // coupon. Under MySQL's own default of REPEATABLE READ this was 0: the
                    // snapshot taken before the lock still showed the other contenders holding
                    // the coupon, so every transaction stripped it. N winners, the bug class
                    // this guards against, fails the assertion either way.
                    const expectedWinners = 1;
                    expect(orderResults.length).toBe(expectedWinners);
                    expect(errorResults.length).toBe(CONCURRENT_ATTEMPTS - expectedWinners);

                    // Capture the post-strip total from one of the error clients' active
                    // orders so we can assert newTotalWithTax exactly. The stripped order
                    // has been recalculated server-side, so its current totalWithTax is
                    // by definition what `newTotalWithTax` should report.
                    let expectedNewTotal: number | undefined;
                    if (errorResults.length > 0) {
                        const errorClientIdx = results.findIndex(
                            (r: any) => r.__typename === 'CouponRemovedDuringCheckoutError',
                        );
                        const { activeOrder: postOrder } =
                            await clients[errorClientIdx].query(getActiveOrderDocument);
                        expectedNewTotal = postOrder!.totalWithTax;
                        // The strip must have increased the total — otherwise the error
                        // should never have been returned.
                        expect(expectedNewTotal).toBeGreaterThan(expectedPreviousTotal);
                    }

                    // Every stripped contender returns CouponRemovedDuringCheckoutError
                    // with exact pre/post totals and only the race coupon listed (no
                    // unrelated codes leaked into removedCouponCodes).
                    for (const err of errorResults) {
                        expect(err.errorCode).toBe('COUPON_REMOVED_DURING_CHECKOUT_ERROR');
                        expect(err.removedCouponCodes).toEqual([RACE_COUPON_CODE]);
                        expect(err.previousTotalWithTax).toBe(expectedPreviousTotal);
                        expect(err.newTotalWithTax).toBe(expectedNewTotal);
                        expect(err.currencyCode).toBe(expectedCurrencyCode);
                    }

                    // Where there's a winner, it kept the coupon and settled.
                    if (expectedWinners === 1) {
                        expect(orderResults[0].couponCodes).toEqual([RACE_COUPON_CODE]);
                    }
                },
            );
        });
    });

    // https://github.com/vendurehq/vendure/issues/4353
    describe('usage limit for auto-applied promotions (no coupon code)', () => {
        async function createNewActiveOrder() {
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-5000').id,
                quantity: 1,
            });
            return addItemToOrder;
        }

        describe('usageLimit', () => {
            let promoWithUsageLimit: PromotionFragment;
            let completedOrderId: string;

            beforeAll(async () => {
                promoWithUsageLimit = await createPromotion({
                    enabled: true,
                    name: 'Auto-applied with usage limit',
                    usageLimit: 1,
                    conditions: [minOrderAmountCondition(1000)],
                    actions: [freeOrderAction],
                });
            });

            afterAll(async () => {
                await deletePromotion(promoWithUsageLimit.id);
            });

            it('auto-applies promotion on first order', async () => {
                await shopClient.asAnonymousUser();
                const order = await createNewActiveOrder();
                orderResultGuard.assertSuccess(order);

                const { activeOrder } = await shopClient.query(getActiveOrderDocument);
                expect(activeOrder!.discounts.length).toBe(1);
                expect(activeOrder!.discounts[0].description).toBe('Auto-applied with usage limit');
                expect(activeOrder!.totalWithTax).toBe(0);

                await shopClient.query(setCustomerDocument, {
                    input: {
                        emailAddress: 'auto-limit-guest@test.com',
                        firstName: 'Auto',
                        lastName: 'Limit',
                    },
                });
                await proceedToArrangingPayment(shopClient);
                const result = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
                orderResultGuard.assertSuccess(result);
                expect(result.state).toBe('PaymentSettled');
                expect(result.active).toBe(false);
                completedOrderId = result.id;
            });

            it('does not auto-apply promotion after usage limit is reached', async () => {
                await shopClient.asAnonymousUser();
                await createNewActiveOrder();

                const { activeOrder } = await shopClient.query(getActiveOrderDocument);
                expect(activeOrder!.discounts.length).toBe(0);
                expect(activeOrder!.totalWithTax).toBe(6000);
            });

            // #4353 — cancelled orders should not count toward usage limits
            it('cancelled orders do not count against usage limit', async () => {
                const { cancelOrder } = await adminClient.query(cancelOrderDocument, {
                    input: {
                        orderId: completedOrderId,
                        cancelShipping: true,
                        reason: 'test',
                    },
                });
                orderResultGuard.assertSuccess(cancelOrder);
                expect(cancelOrder.state).toBe('Cancelled');

                await shopClient.asAnonymousUser();
                await createNewActiveOrder();

                const { activeOrder } = await shopClient.query(getActiveOrderDocument);
                expect(activeOrder!.discounts.length).toBe(1);
                expect(activeOrder!.discounts[0].description).toBe('Auto-applied with usage limit');
                expect(activeOrder!.totalWithTax).toBe(0);
            });
        });

        describe('perCustomerUsageLimit', () => {
            let promoWithPerCustomerLimit: PromotionFragment;

            beforeAll(async () => {
                promoWithPerCustomerLimit = await createPromotion({
                    enabled: true,
                    name: 'Auto-applied with per-customer limit',
                    perCustomerUsageLimit: 1,
                    conditions: [minOrderAmountCondition(1000)],
                    actions: [freeOrderAction],
                });
            });

            afterAll(async () => {
                await deletePromotion(promoWithPerCustomerLimit.id);
            });

            function logInAsRegisteredCustomer() {
                return shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            }

            it('auto-applies promotion on first order for signed-in customer', async () => {
                await logInAsRegisteredCustomer();
                const order = await createNewActiveOrder();
                orderResultGuard.assertSuccess(order);

                const { activeOrder } = await shopClient.query(getActiveOrderDocument);
                expect(activeOrder!.discounts.length).toBe(1);
                expect(activeOrder!.discounts[0].description).toBe('Auto-applied with per-customer limit');
                expect(activeOrder!.totalWithTax).toBe(0);

                await proceedToArrangingPayment(shopClient);
                const result = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
                orderResultGuard.assertSuccess(result);
                expect(result.state).toBe('PaymentSettled');
                expect(result.active).toBe(false);
            });

            it('does not auto-apply promotion after per-customer limit is reached', async () => {
                await logInAsRegisteredCustomer();
                await createNewActiveOrder();

                const { activeOrder } = await shopClient.query(getActiveOrderDocument);
                expect(activeOrder!.discounts.length).toBe(0);
                expect(activeOrder!.totalWithTax).toBe(6000);
            });

            it('still auto-applies for a different customer', async () => {
                await shopClient.asUserWithCredentials('trevor_donnelly7@hotmail.com', 'test');
                await createNewActiveOrder();

                const { activeOrder } = await shopClient.query(getActiveOrderDocument);
                expect(activeOrder!.discounts.length).toBe(1);
                expect(activeOrder!.discounts[0].description).toBe('Auto-applied with per-customer limit');
                expect(activeOrder!.totalWithTax).toBe(0);
            });
        });
    });

    describe('promotion which applies no discount', () => {
        const couponCode = 'NO_DISCOUNT_ON_THIS_CART';
        let promotion: PromotionFragment;

        beforeAll(async () => {
            promotion = await createPromotion({
                enabled: true,
                name: '50% off item-5000 only',
                couponCode,
                perCustomerUsageLimit: 1,
                conditions: [],
                actions: [
                    {
                        code: productsPercentageDiscount.code,
                        arguments: [
                            { name: 'discount', value: '50' },
                            {
                                name: 'productVariantIds',
                                value: `["${getVariantBySlug('item-5000').id}"]`,
                            },
                        ],
                    },
                ],
            });
        });

        afterAll(async () => {
            await deletePromotion(promotion.id);
        });

        function addGuestCustomerToOrder() {
            return shopClient.query(setCustomerDocument, {
                input: {
                    emailAddress: 'no-discount-guest@test.com',
                    firstName: 'No Discount',
                    lastName: 'Customer',
                },
            });
        }

        it('is not added to the Order and does not consume a usage', async () => {
            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderDocument, {
                // Not one of the Promotion's ProductVariants, so the action discounts nothing
                productVariantId: getVariantBySlug('item-1000').id,
                quantity: 1,
            });
            const { setCustomerForOrder } = await addGuestCustomerToOrder();
            orderResultGuard.assertSuccess(setCustomerForOrder);

            const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, { couponCode });
            orderResultGuard.assertSuccess(applyCouponCode);

            // The customer typed the code, so it stays on the Order even though it discounts nothing
            expect(applyCouponCode.couponCodes).toEqual([couponCode]);
            expect(applyCouponCode.discounts).toEqual([]);
            const orderCode = applyCouponCode.code;

            await proceedToArrangingPayment(shopClient);
            const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            orderResultGuard.assertSuccess(order);
            expect(order.state).toBe('PaymentSettled');

            const { orderByCode } = await shopClient.query(getOrderPromotionsByCodeDocument, {
                code: orderCode,
            });
            expect(orderByCode!.promotions).toEqual([]);

            // The customer's single allowed usage is still available
            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-5000').id,
                quantity: 1,
            });
            const { setCustomerForOrder: setCustomerForSecondOrder } = await addGuestCustomerToOrder();
            orderResultGuard.assertSuccess(setCustomerForSecondOrder);

            const { applyCouponCode: secondUse } = await shopClient.query(applyCouponCodeDocument, {
                couponCode,
            });
            orderResultGuard.assertSuccess(secondUse);

            expect(secondUse.discounts.length).toBe(1);
            expect(secondUse.totalWithTax).toBe(3000);
        });
    });

    // https://github.com/vendurehq/vendure/issues/710
    it('removes order-level discount made invalid by removing OrderLine', async () => {
        const promotion = await createPromotion({
            enabled: true,
            name: 'Test Promo',
            conditions: [minOrderAmountCondition(10000)],
            actions: [
                {
                    code: orderFixedDiscount.code,
                    arguments: [{ name: 'discount', value: '1000' }],
                },
            ],
        });

        await shopClient.asAnonymousUser();
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: getVariantBySlug('item-1000').id,
            quantity: 8,
        });
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: getVariantBySlug('item-5000').id,
            quantity: 1,
        });
        orderResultGuard.assertSuccess(addItemToOrder);
        expect(addItemToOrder.discounts.length).toBe(1);
        expect(addItemToOrder.discounts[0].description).toBe('Test Promo');

        const { activeOrder: check1 } = await shopClient.query(getActiveOrderDocument);
        expect(check1!.discounts.length).toBe(1);
        expect(check1!.discounts[0].description).toBe('Test Promo');

        const { removeOrderLine } = await shopClient.query(removeItemFromOrderDocument, {
            orderLineId: addItemToOrder.lines[1].id,
        });

        orderResultGuard.assertSuccess(removeOrderLine);
        expect(removeOrderLine.discounts.length).toBe(0);

        const { activeOrder: check2 } = await shopClient.query(getActiveOrderDocument);
        expect(check2!.discounts.length).toBe(0);
    });

    // https://github.com/vendurehq/vendure/issues/1492
    it('correctly handles pro-ration of variants with 0 price', async () => {
        const couponCode = '20%_off_order';
        const promotion = await createPromotion({
            enabled: true,
            name: '20% discount on order',
            couponCode,
            conditions: [],
            actions: [
                {
                    code: orderPercentageDiscount.code,
                    arguments: [{ name: 'discount', value: '20' }],
                },
            ],
        });
        await shopClient.asAnonymousUser();
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: getVariantBySlug('item-100').id,
            quantity: 1,
        });
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: getVariantBySlug('item-0').id,
            quantity: 1,
        });
        const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, { couponCode });
        orderResultGuard.assertSuccess(applyCouponCode);
        expect(applyCouponCode.totalWithTax).toBe(96);
    });

    // https://github.com/vendurehq/vendure/issues/2385
    describe('prevents negative line price', () => {
        const TAX_INCLUDED_CHANNEL_TOKEN_2 = 'tax_included_channel_2';
        const couponCode1 = '100%_off';
        // A coupon code is unique in a Store, so the two Promotions have their own codes
        const couponCode2 = '20%_off';
        let taxIncludedChannel: ChannelFragment;

        beforeAll(async () => {
            // Create a channel where the prices include tax, so we can ensure
            // that PromotionActions are working as expected when taxes are included
            const { createChannel } = await adminClient.query(createChannelDocument, {
                input: {
                    code: 'tax-included-channel-2',
                    defaultCurrencyCode: CurrencyCode.GBP,
                    pricesIncludeTax: true,
                    defaultTaxZoneId: 'T_1',
                    defaultShippingZoneId: 'T_1',
                    defaultLanguageCode: LanguageCode.en,
                    token: TAX_INCLUDED_CHANNEL_TOKEN_2,
                },
            });
            taxIncludedChannel = createChannel as ChannelFragment;
            await adminClient.query(assignProductToChannelDocument, {
                input: {
                    channelId: taxIncludedChannel.id,
                    priceFactor: 1,
                    productIds: products.map(p => p.id),
                },
            });
            const item1000 = getVariantBySlug('item-1000')!;
            const promo100 = await createPromotion({
                enabled: true,
                name: '100% discount ',
                couponCode: couponCode1,
                conditions: [],
                actions: [
                    {
                        code: productsPercentageDiscount.code,
                        arguments: [
                            { name: 'discount', value: '100' },
                            {
                                name: 'productVariantIds',
                                value: `["${item1000.id}"]`,
                            },
                        ],
                    },
                ],
            });
            const promo20 = await createPromotion({
                enabled: true,
                name: '20% discount ',
                couponCode: couponCode2,
                conditions: [],
                actions: [
                    {
                        code: productsPercentageDiscount.code,
                        arguments: [
                            { name: 'discount', value: '20' },
                            {
                                name: 'productVariantIds',
                                value: `["${item1000.id}"]`,
                            },
                        ],
                    },
                ],
            });
            await adminClient.query(assignPromotionsToChannelDocument, {
                input: {
                    promotionIds: [promo100.id, promo20.id],
                    channelId: taxIncludedChannel.id,
                },
            });
        });

        it('prices exclude tax', async () => {
            await shopClient.asAnonymousUser();
            const item1000 = getVariantBySlug('item-1000')!;

            await shopClient.query(applyCouponCodeDocument, { couponCode: couponCode1 });

            await shopClient.query(addItemToOrderDocument, {
                productVariantId: item1000.id,
                quantity: 1,
            });

            const { activeOrder: check1 } = await shopClient.query(getActiveOrderDocument);

            expect(check1!.lines[0].discountedUnitPriceWithTax).toBe(0);
            expect(check1!.totalWithTax).toBe(0);

            await shopClient.query(applyCouponCodeDocument, { couponCode: couponCode2 });

            const { activeOrder: check2 } = await shopClient.query(getActiveOrderDocument);
            expect(check2!.lines[0].discountedUnitPriceWithTax).toBe(0);
            expect(check2!.totalWithTax).toBe(0);
        });

        it('prices include tax', async () => {
            shopClient.setChannelToken(TAX_INCLUDED_CHANNEL_TOKEN_2);
            await shopClient.asAnonymousUser();
            const item1000 = getVariantBySlug('item-1000')!;

            await shopClient.query(applyCouponCodeDocument, { couponCode: couponCode1 });

            await shopClient.query(addItemToOrderDocument, {
                productVariantId: item1000.id,
                quantity: 1,
            });

            const { activeOrder: check1 } = await shopClient.query(getActiveOrderDocument);

            expect(check1!.lines[0].discountedUnitPriceWithTax).toBe(0);
            expect(check1!.totalWithTax).toBe(0);

            await shopClient.query(applyCouponCodeDocument, { couponCode: couponCode2 });

            const { activeOrder: check2 } = await shopClient.query(getActiveOrderDocument);
            expect(check2!.lines[0].discountedUnitPriceWithTax).toBe(0);
            expect(check2!.totalWithTax).toBe(0);
        });
    });

    describe('updatePromotion with an action that requires a condition', () => {
        const buyXGetYCondition = () => ({
            code: buyXGetYFreeCondition.code,
            arguments: [
                { name: 'amountX', value: '1' },
                { name: 'variantIdsX', value: JSON.stringify([getVariantBySlug('item-100').id]) },
                { name: 'amountY', value: '1' },
                { name: 'variantIdsY', value: JSON.stringify([getVariantBySlug('item-1000').id]) },
            ],
        });
        const buyXGetYAction = { code: buyXGetYFreeAction.code, arguments: [] };
        const requiredConditionMessage = `The PromotionAction "${buyXGetYFreeAction.code}" requires the following conditions: ${buyXGetYFreeCondition.code}`;

        let buyXGetYPromotion: PromotionFragment;
        let otherPromotion: PromotionFragment;

        beforeAll(async () => {
            buyXGetYPromotion = await createPromotion({
                enabled: true,
                name: 'Buy X get Y',
                couponCode: 'BUY_X_GET_Y',
                conditions: [buyXGetYCondition()],
                actions: [buyXGetYAction],
            });
            otherPromotion = await createPromotion({
                enabled: true,
                name: 'Ten percent off',
                couponCode: 'TEN_OFF',
                conditions: [minOrderAmountCondition(0)],
                actions: [
                    {
                        code: orderPercentageDiscount.code,
                        arguments: [{ name: 'discount', value: '10' }],
                    },
                ],
            });
        });

        afterAll(async () => {
            await deletePromotion(buyXGetYPromotion.id);
            await deletePromotion(otherPromotion.id);
        });

        it(
            'rejects replacing the required condition',
            assertThrowsWithMessage(
                () =>
                    adminClient.query(updatePromotionDocument, {
                        input: { id: buyXGetYPromotion.id, conditions: [minOrderAmountCondition(0)] },
                    }),
                requiredConditionMessage,
            ),
        );

        it(
            'rejects adding the action without its required condition',
            assertThrowsWithMessage(
                () =>
                    adminClient.query(updatePromotionDocument, {
                        input: { id: otherPromotion.id, actions: [buyXGetYAction] },
                    }),
                requiredConditionMessage,
            ),
        );

        it('the coupon can still be applied', async () => {
            const { promotion } = await adminClient.query(getPromotionDocument, { id: buyXGetYPromotion.id });
            expect(promotion!.conditions.map(c => c.code)).toEqual([buyXGetYFreeCondition.code]);

            shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-100').id,
                quantity: 1,
            });
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-1000').id,
                quantity: 1,
            });
            const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                couponCode: 'BUY_X_GET_Y',
            });
            orderResultGuard.assertSuccess(applyCouponCode);
            expect(applyCouponCode.couponCodes).toEqual(['BUY_X_GET_Y']);
            const freeLine = applyCouponCode.lines.find(
                l => l.productVariant.id === getVariantBySlug('item-1000').id,
            );
            expect(freeLine!.discounts.map(d => d.description)).toEqual(['Buy X get Y']);
            expect(freeLine!.discountedUnitPriceWithTax).toBe(0);
        });

        it('a promotion already saved without the required condition can still be disabled', async () => {
            // Writes the invalid state with the repository because updatePromotion rejects it
            await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Promotion)
                .update(
                    { couponCode: 'TEN_OFF' },
                    { actions: [{ code: buyXGetYFreeAction.code, args: [] }] },
                );

            const { updatePromotion } = await adminClient.query(updatePromotionDocument, {
                input: { id: otherPromotion.id, enabled: false },
            });
            expect((updatePromotion as PromotionFragment).enabled).toBe(false);
        });
    });

    // https://github.com/vendurehq/vendure/issues/2052
    describe('multi-channel usage', () => {
        const SECOND_CHANNEL_TOKEN = 'second_channel_token';
        const THIRD_CHANNEL_TOKEN = 'third_channel_token';
        const promoCode = 'TEST_COMMON_CODE';

        async function createChannelAndAssignProducts(code: string, token: string) {
            const result = await adminClient.query(createChannelDocument, {
                input: {
                    code,
                    token,
                    defaultLanguageCode: LanguageCode.en,
                    defaultCurrencyCode: CurrencyCode.GBP,
                    pricesIncludeTax: true,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                },
            });

            await adminClient.query(assignProductToChannelDocument, {
                input: {
                    channelId: (result.createChannel as ChannelFragment).id,
                    priceFactor: 1,
                    productIds: products.map(p => p.id),
                },
            });

            return result.createChannel as ChannelFragment;
        }

        async function addItemAndApplyPromoCode() {
            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-5000').id,
                quantity: 1,
            });

            const { applyCouponCode } = await shopClient.query(applyCouponCodeDocument, {
                couponCode: promoCode,
            });

            orderResultGuard.assertSuccess(applyCouponCode);
            return applyCouponCode;
        }

        beforeAll(async () => {
            await createChannelAndAssignProducts('second-channel', SECOND_CHANNEL_TOKEN);
            await createChannelAndAssignProducts('third-channel', THIRD_CHANNEL_TOKEN);
        });

        it('create promotion in second channel', async () => {
            adminClient.setChannelToken(SECOND_CHANNEL_TOKEN);

            const result = await createPromotion({
                enabled: true,
                name: 'common-promotion-second-channel',
                couponCode: promoCode,
                actions: [
                    {
                        code: orderPercentageDiscount.code,
                        arguments: [{ name: 'discount', value: '20' }],
                    },
                ],
                conditions: [],
            });

            expect(result.name).toBe('common-promotion-second-channel');
        });

        it('create promotion in third channel', async () => {
            adminClient.setChannelToken(THIRD_CHANNEL_TOKEN);

            const result = await createPromotion({
                enabled: true,
                name: 'common-promotion-third-channel',
                couponCode: promoCode,
                actions: [
                    {
                        code: orderPercentageDiscount.code,
                        arguments: [{ name: 'discount', value: '20' }],
                    },
                ],
                conditions: [],
            });

            expect(result.name).toBe('common-promotion-third-channel');
        });

        it('applies promotion in second channel', async () => {
            shopClient.setChannelToken(SECOND_CHANNEL_TOKEN);

            const result = await addItemAndApplyPromoCode();
            expect(result.discounts.length).toBe(1);
            expect(result.discounts[0].description).toBe('common-promotion-second-channel');
        });

        it('applies promotion in third channel', async () => {
            shopClient.setChannelToken(THIRD_CHANNEL_TOKEN);

            const result = await addItemAndApplyPromoCode();
            expect(result.discounts.length).toBe(1);
            expect(result.discounts[0].description).toBe('common-promotion-third-channel');
        });

        it('applies promotion from current channel, not default channel', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const defaultChannelPromotion = await createPromotion({
                enabled: true,
                name: 'common-promotion-default-channel',
                couponCode: promoCode,
                actions: [
                    {
                        code: orderPercentageDiscount.code,
                        arguments: [{ name: 'discount', value: '20' }],
                    },
                ],
                conditions: [],
            });

            shopClient.setChannelToken(SECOND_CHANNEL_TOKEN);

            const result = await addItemAndApplyPromoCode();
            expect(result.discounts.length).toBe(1);
            expect(result.discounts[0].description).toBe('common-promotion-second-channel');
        });
    });

    // #5605: recalculating an unchanged order must not cycle item promotions behind an order total condition
    describe('item promotion with minimumOrderAmount condition', () => {
        let promotion: PromotionFragment;

        beforeAll(async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            promotion = await createPromotion({
                enabled: true,
                name: '50% off items over 10000',
                conditions: [
                    {
                        code: minimumOrderAmount.code,
                        arguments: [
                            { name: 'amount', value: '10000' },
                            { name: 'taxInclusive', value: 'false' },
                        ],
                    },
                ],
                actions: [
                    {
                        code: productsPercentageDiscount.code,
                        arguments: [
                            { name: 'discount', value: '50' },
                            {
                                name: 'productVariantIds',
                                value: JSON.stringify([
                                    getVariantBySlug('item-1000').id,
                                    getVariantBySlug('item-5000').id,
                                ]),
                            },
                        ],
                    },
                ],
            });
        });

        afterAll(async () => {
            await deletePromotion(promotion.id);
        });

        it('keeps the same discounts on every recalculation through to payment', async () => {
            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-1000').id,
                quantity: 6,
            });
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: getVariantBySlug('item-5000').id,
                quantity: 1,
            });

            // 6000 + 5000 meets the minimum, so the first line gets 50% off. The discounted
            // subtotal of 8000 no longer meets it, so the second line is not discounted.
            const { activeOrder: firstCalculation } = await shopClient.query(getActiveOrderDocument);
            expect(firstCalculation!.subTotal).toBe(8000);
            expect(firstCalculation!.lines.map(l => l.discounts.length)).toEqual([1, 0]);

            const secondLineId = firstCalculation!.lines[1].id;
            for (let i = 0; i < 3; i++) {
                const { adjustOrderLine } = await shopClient.query(adjustItemQuantityDocument, {
                    orderLineId: secondLineId,
                    quantity: 1,
                });
                orderResultGuard.assertSuccess(adjustOrderLine);
                expect(adjustOrderLine.subTotal).toBe(8000);
                expect(adjustOrderLine.lines.map(l => l.discounts.length)).toEqual([1, 0]);
            }

            await shopClient.query(setCustomerDocument, {
                input: {
                    emailAddress: 'minimum-order-amount@test.com',
                    firstName: 'Guest',
                    lastName: 'Customer',
                },
            });
            await proceedToArrangingPayment(shopClient);
            const order = await addPaymentToOrder(shopClient, testSuccessfulPaymentMethod);
            orderResultGuard.assertSuccess(order);
            expect(order.state).toBe('PaymentSettled');
            expect(order.subTotal).toBe(8000);
            expect(order.subTotalWithTax).toBe(9600);
            expect(order.lines.map(l => l.discounts.length)).toEqual([1, 0]);
            expect(order.payments![0].amount).toBe(order.totalWithTax);
        });
    });

    async function getProducts() {
        const result = await adminClient.query(getProductsWithVariantPricesDocument, {
            options: {
                take: 10,
                skip: 0,
            },
        });
        products = result.products.items;
    }

    async function createGlobalPromotions() {
        const { facets } = await adminClient.query(getFacetListDocument);
        const saleFacetValue = facets.items[0].values[0];
        await createPromotion({
            enabled: true,
            name: 'Promo not yet started',
            startsAt: new Date(2199, 0, 0).toISOString(),
            conditions: [minOrderAmountCondition(100)],
            actions: [freeOrderAction],
        });

        const deletedPromotion = await createPromotion({
            enabled: true,
            name: 'Deleted promotion',
            conditions: [minOrderAmountCondition(100)],
            actions: [freeOrderAction],
        });
        await deletePromotion(deletedPromotion.id);
    }

    async function createPromotion(
        input: Omit<CreatePromotionInput, 'translations'> & { name: string },
    ): Promise<PromotionFragment> {
        const correctedInput = {
            ...input,
            translations: [{ languageCode: LanguageCode.en, name: input.name }],
        };
        delete (correctedInput as any).name;
        const result = await adminClient.query(createPromotionDocument, {
            input: correctedInput,
        });
        return result.createPromotion as PromotionFragment;
    }

    function getVariantBySlug(
        slug: 'item-100' | 'item-1000' | 'item-5000' | 'item-sale-100' | 'item-sale-1000' | 'item-0',
    ): ProductVariant {
        return products.find(p => p.slug === slug)!.variants[0];
    }

    async function deletePromotion(promotionId: string) {
        await adminClient.query(deletePromotionDocument, { id: promotionId });
    }
});

const orderPromotionsDocument = adminGraphql(`
    query OrderPromotions($id: ID!) {
        order(id: $id) {
            id
            promotions {
                id
            }
        }
    }
`);
