import { ConfigArg } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { describe, expect, it, vi } from 'vitest';

import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { createRequestContext } from '../../../testing/order-test-utils';

import { productsPercentageDiscount } from './product-percentage-discount-action';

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

const ctx = createRequestContext({ pricesIncludeTax: false });

function buildArgs(discount: number, productVariantIds: ID[]): ConfigArg[] {
    return [
        { name: 'discount', value: String(discount) },
        { name: 'productVariantIds', value: JSON.stringify(productVariantIds.map(String)) },
    ] as ConfigArg[];
}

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

function execute(orderLine: OrderLine, args: ConfigArg[]) {
    return productsPercentageDiscount.execute(ctx, orderLine, args, undefined as any, {} as Promotion);
}

describe('productsPercentageDiscount', () => {
    it('discounts a line of a listed variant', async () => {
        expect(await execute(line('v1', 1000), buildArgs(10, ['v1']))).toBe(-100);
    });

    it('does not discount a line of another variant', async () => {
        expect(await execute(line('v2', 1000), buildArgs(10, ['v1']))).toBe(0);
    });

    it('discounts each line of a kit when the kit is listed', async () => {
        const args = buildArgs(10, ['kit1']);

        expect(await execute(line('body', 3000, 'g1'), args)).toBe(-300);
        expect(await execute(line('battery', 500, 'g1'), args)).toBe(-50);
    });

    it('discounts a component line of a kit when the component is listed', async () => {
        const args = buildArgs(10, ['battery']);

        expect(await execute(line('body', 3000, 'g1'), args)).toBe(0);
        expect(await execute(line('battery', 500, 'g1'), args)).toBe(-50);
    });

    it('discounts a line once when the kit and its component are listed', async () => {
        expect(await execute(line('battery', 500, 'g1'), buildArgs(10, ['kit1', 'battery']))).toBe(-50);
    });
});
