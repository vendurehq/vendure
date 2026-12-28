import { ConfigArg } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { FacetValueChecker } from '../../../service/helpers/facet-value-checker/facet-value-checker';
import { createRequestContext } from '../../../testing/order-test-utils';

import { discountOnItemWithFacets } from './facet-values-percentage-discount-action';

vi.mock('../utils/kit-lines', async importOriginal => ({
    ...(await importOriginal<typeof import('../utils/kit-lines')>()),
    KitLines: class {
        init() {
            // The stub needs no services
        }
        getKitVariantId(_ctx: unknown, l: OrderLine) {
            return Promise.resolve(l.groupId != null ? 'kit1' : null);
        }
    },
}));

// The variants which have the facet value 'f1'
let variantsWithFacet: ID[] = [];

const mockFacetValueChecker = {
    hasFacetValues: async (l: OrderLine) => variantsWithFacet.includes(l.productVariant.id),
    variantHasFacetValues: async (variantId: ID) => variantsWithFacet.includes(variantId),
} as unknown as FacetValueChecker;

const mockInjector = {
    get: (token: unknown) => {
        if (token === FacetValueChecker) return mockFacetValueChecker;
    },
};

const ctx = createRequestContext({ pricesIncludeTax: false });
const args = [
    { name: 'discount', value: '10' },
    { name: 'facets', value: JSON.stringify(['f1']) },
] as ConfigArg[];

function line(variantId: ID, unitPrice: number, groupId: ID | null = null): OrderLine {
    const orderLine = new OrderLine({
        productVariant: new ProductVariant({ id: variantId }),
        quantity: 1,
        groupId,
        groupQuantity: groupId != null ? 1 : null,
    });
    vi.spyOn(orderLine, 'getUnitPriceForPromotion').mockReturnValue(unitPrice);
    return orderLine;
}

function execute(orderLine: OrderLine) {
    return discountOnItemWithFacets.execute(ctx, orderLine, args, undefined as any, {} as Promotion);
}

describe('discountOnItemWithFacets', () => {
    beforeAll(async () => {
        await discountOnItemWithFacets.init(mockInjector as any);
    });

    it('discounts a line whose variant has the facet values', async () => {
        variantsWithFacet = ['v1'];

        expect(await execute(line('v1', 1000))).toBe(-100);
        expect(await execute(line('v2', 1000))).toBe(0);
    });

    it('discounts each line of a kit when the kit has the facet values', async () => {
        variantsWithFacet = ['kit1'];

        expect(await execute(line('body', 3000, 'g1'))).toBe(-300);
        expect(await execute(line('battery', 500, 'g1'))).toBe(-50);
    });

    it('discounts a component line of a kit when the component has the facet values', async () => {
        variantsWithFacet = ['battery'];

        expect(await execute(line('body', 3000, 'g1'))).toBe(0);
        expect(await execute(line('battery', 500, 'g1'))).toBe(-50);
    });

    it('discounts a line once when the kit and its component have the facet values', async () => {
        variantsWithFacet = ['kit1', 'battery'];

        expect(await execute(line('battery', 500, 'g1'))).toBe(-50);
    });
});
