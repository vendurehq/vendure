/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { ID } from '@vendure/common/lib/shared-types';
import {
    containsProducts,
    discountOnItemWithFacets,
    hasFacetValues,
    idsAreEqual,
    mergeConfig,
    minimumOrderAmount,
    orderPercentageDiscount,
    productsPercentageDiscount,
    ProductVariant,
    RequestContext,
    VariantComponent,
    VariantComponentStrategy,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { ResultOf, graphql as shopGraphql } from './graphql/graphql-shop';
import {
    createPromotionDocument,
    deletePromotionDocument,
    getFacetListDocument,
} from './graphql/shared-definitions';

// The ids of the variants of e2e-products-kit-promotions.csv in the database
const KIT_ID = 1;
const BODY_ID = 2;
const BATTERY_ID = 3;

/**
 * The camera kit contains one camera body and two batteries.
 */
class CameraKitStrategy implements VariantComponentStrategy {
    getComponents(ctx: RequestContext, variant: ProductVariant): VariantComponent[] {
        if (idsAreEqual(variant.id, KIT_ID)) {
            return [
                { productVariantId: BODY_ID, quantity: 1 },
                { productVariantId: BATTERY_ID, quantity: 2 },
            ];
        }
        return [{ productVariantId: variant.id, quantity: 1 }];
    }
}

const kitOrderFragment = shopGraphql(`
    fragment KitOrder on Order {
        id
        subTotal
        discounts {
            description
            amount
        }
        lineGroups {
            id
            quantity
            discountedLinePrice
        }
        lines {
            id
            quantity
            discountedLinePrice
            productVariant {
                id
            }
        }
    }
`);

const addItemToOrderDocument = shopGraphql(
    `
        mutation AddKitToOrder($productVariantId: ID!, $quantity: Int!) {
            addItemToOrder(productVariantId: $productVariantId, quantity: $quantity) {
                ...KitOrder
                ... on ErrorResult {
                    errorCode
                    message
                }
            }
        }
    `,
    [kitOrderFragment],
);

const adjustOrderLineGroupDocument = shopGraphql(
    `
        mutation AdjustKit($orderLineGroupId: ID!, $quantity: Int!) {
            adjustOrderLineGroup(orderLineGroupId: $orderLineGroupId, quantity: $quantity) {
                ...KitOrder
                ... on ErrorResult {
                    errorCode
                    message
                }
            }
        }
    `,
    [kitOrderFragment],
);

type KitOrder = ResultOf<typeof kitOrderFragment>;

describe('Promotions on kits', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            catalogOptions: { variantComponentStrategy: new CameraKitStrategy() },
        }),
    );

    let kitFacetValueId: string;
    let batteryFacetValueId: string;
    const promotionIds: string[] = [];

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-kit-promotions.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        const { facets } = await adminClient.query(getFacetListDocument);
        const values = facets.items.flatMap(facet => facet.values);
        kitFacetValueId = values.find(value => value.code === 'kit')!.id;
        batteryFacetValueId = values.find(value => value.code === 'battery')!.id;
    }, TEST_SETUP_TIMEOUT_MS);

    afterEach(async () => {
        for (const id of promotionIds.splice(0)) {
            await adminClient.query(deletePromotionDocument, { id });
        }
    });

    afterAll(async () => {
        await server.destroy();
    });

    async function createPromotion(
        conditions: Array<{ code: string; arguments: Array<{ name: string; value: string }> }>,
        actions: Array<{ code: string; arguments: Array<{ name: string; value: string }> }>,
    ) {
        const { createPromotion: result } = await adminClient.query(createPromotionDocument, {
            input: {
                enabled: true,
                conditions,
                actions,
                translations: [{ languageCode: 'en' as any, name: `Kit promotion ${promotionIds.length}` }],
            },
        });
        expect((result as { errorCode?: string }).errorCode).toBeUndefined();
        promotionIds.push((result as { id: string }).id);
    }

    function variantIds(...ids: number[]) {
        return { name: 'productVariantIds', value: JSON.stringify(ids.map(id => `T_${id}`)) };
    }

    function facetIds(...ids: string[]) {
        return { name: 'facets', value: JSON.stringify(ids) };
    }

    const tenPercent = { name: 'discount', value: '10' };
    // A Promotion needs a condition or a coupon code
    const anyOrder = {
        code: minimumOrderAmount.code,
        arguments: [
            { name: 'amount', value: '0' },
            { name: 'taxInclusive', value: 'false' },
        ],
    };

    async function addKits(quantity: number): Promise<KitOrder> {
        await shopClient.asAnonymousUser();
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: `T_${KIT_ID}`,
            quantity,
        });
        expect((addItemToOrder as { errorCode?: string }).errorCode).toBeUndefined();
        return addItemToOrder as KitOrder;
    }

    function discountedLinePriceOf(order: KitOrder, variantId: ID): number {
        return order.lines.find(line => idsAreEqual(line.productVariant.id, `T_${variantId}`))!
            .discountedLinePrice;
    }

    it('spreads the kit price over the component lines', async () => {
        const order = await addKits(1);

        expect(order.lines.length).toBe(2);
        expect(discountedLinePriceOf(order, BODY_ID)).toBe(8000);
        expect(discountedLinePriceOf(order, BATTERY_ID)).toBe(2000);
    });

    it('a percentage discount on the kit discounts every line of the kit', async () => {
        await createPromotion(
            [anyOrder],
            [{ code: productsPercentageDiscount.code, arguments: [tenPercent, variantIds(KIT_ID)] }],
        );

        const order = await addKits(1);

        expect(discountedLinePriceOf(order, BODY_ID)).toBe(7200);
        expect(discountedLinePriceOf(order, BATTERY_ID)).toBe(1800);
        expect(order.lineGroups[0].discountedLinePrice).toBe(9000);
    });

    it('a percentage discount on a component discounts only that component in the kit', async () => {
        await createPromotion(
            [anyOrder],
            [{ code: productsPercentageDiscount.code, arguments: [tenPercent, variantIds(BATTERY_ID)] }],
        );

        const order = await addKits(1);

        expect(discountedLinePriceOf(order, BODY_ID)).toBe(8000);
        expect(discountedLinePriceOf(order, BATTERY_ID)).toBe(1800);
    });

    it('a kit promotion and a component promotion both apply to the component line', async () => {
        await createPromotion(
            [anyOrder],
            [{ code: productsPercentageDiscount.code, arguments: [tenPercent, variantIds(KIT_ID)] }],
        );
        await createPromotion(
            [anyOrder],
            [{ code: productsPercentageDiscount.code, arguments: [tenPercent, variantIds(BATTERY_ID)] }],
        );

        const order = await addKits(1);

        expect(discountedLinePriceOf(order, BODY_ID)).toBe(7200);
        expect(discountedLinePriceOf(order, BATTERY_ID)).toBe(1600);
    });

    it('a percentage discount on the kit and its component discounts each line once', async () => {
        await createPromotion(
            [anyOrder],
            [
                {
                    code: productsPercentageDiscount.code,
                    arguments: [tenPercent, variantIds(KIT_ID, BATTERY_ID)],
                },
            ],
        );

        const order = await addKits(1);

        expect(discountedLinePriceOf(order, BODY_ID)).toBe(7200);
        expect(discountedLinePriceOf(order, BATTERY_ID)).toBe(1800);
    });

    it('containsProducts counts the units of the kit', async () => {
        await createPromotion(
            [
                {
                    code: containsProducts.code,
                    arguments: [{ name: 'minimum', value: '2' }, variantIds(KIT_ID)],
                },
            ],
            [{ code: orderPercentageDiscount.code, arguments: [tenPercent] }],
        );

        // 1 kit has 3 component units, but it is 1 unit of the kit
        const order = await addKits(1);
        expect(order.discounts).toEqual([]);

        const { adjustOrderLineGroup } = await shopClient.query(adjustOrderLineGroupDocument, {
            orderLineGroupId: order.lineGroups[0].id,
            quantity: 2,
        });
        expect((adjustOrderLineGroup as KitOrder).discounts.length).toBe(1);
    });

    it('containsProducts counts the units of a component in a kit', async () => {
        await createPromotion(
            [
                {
                    code: containsProducts.code,
                    arguments: [{ name: 'minimum', value: '2' }, variantIds(BATTERY_ID)],
                },
            ],
            [{ code: orderPercentageDiscount.code, arguments: [tenPercent] }],
        );

        const order = await addKits(1);

        expect(order.discounts.length).toBe(1);
    });

    it('hasFacetValues and discountOnItemWithFacets match the facets of the kit', async () => {
        await createPromotion(
            [
                {
                    code: hasFacetValues.code,
                    arguments: [{ name: 'minimum', value: '1' }, facetIds(kitFacetValueId)],
                },
            ],
            [{ code: discountOnItemWithFacets.code, arguments: [tenPercent, facetIds(kitFacetValueId)] }],
        );

        const order = await addKits(1);

        expect(discountedLinePriceOf(order, BODY_ID)).toBe(7200);
        expect(discountedLinePriceOf(order, BATTERY_ID)).toBe(1800);
    });

    it('hasFacetValues and discountOnItemWithFacets match the facets of a component in the kit', async () => {
        await createPromotion(
            [
                {
                    code: hasFacetValues.code,
                    arguments: [{ name: 'minimum', value: '2' }, facetIds(batteryFacetValueId)],
                },
            ],
            [{ code: discountOnItemWithFacets.code, arguments: [tenPercent, facetIds(batteryFacetValueId)] }],
        );

        const order = await addKits(1);

        expect(discountedLinePriceOf(order, BODY_ID)).toBe(8000);
        expect(discountedLinePriceOf(order, BATTERY_ID)).toBe(1800);
    });
});
