import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { beforeAll, describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { OrderPricingOptions, OrderPricingReason } from '../../../config/order/order-pricing-strategy';
import { OrderTaxRounding } from '../../../config/tax/order-tax-rounding';
import { Order } from '../../../entity/order/order.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import {
    createGoldenOrder,
    createPromotions,
    goldenCases,
    goldenRecord,
} from '../../../testing/order-pricing-golden-orders';
import { createOrderPricingTestModule } from '../../../testing/order-pricing-test-module';
import {
    createRequestContext,
    taxRateDefaultReduced,
    taxRateDefaultStandard,
} from '../../../testing/order-test-utils';

import { OrderPricingRunner } from './order-pricing-runner';

/**
 * The golden pricing snapshots beyond the cart: checkout, and a placed order priced again after
 * the tax rates changed (keeping the paid tax), with `recalculateTax`, with `freezePromotions`, and
 * modified with a changed quantity. The fixture was made by the pricing code before the
 * performance work (c75e66fde). `UPDATE_PRICING_GOLDEN=1` writes it again; do that only for a
 * change that is meant to change prices.
 */
const FIXTURE = path.join(__dirname, 'fixtures', 'order-pricing-golden-placed.json');
const SIZES = [1, 3, 5, 13, 60];

describe('order pricing golden snapshots of placed orders', () => {
    let runner: OrderPricingRunner;
    let setTaxRounding: (taxRounding: OrderTaxRounding) => void;

    beforeAll(async () => {
        ({ runner, setTaxRounding } = await createOrderPricingTestModule());
    });

    async function snapshotOf(
        ctx: RequestContext,
        order: Order,
        lines: number,
        promotions: Promotion[],
        reason: OrderPricingReason,
        options: OrderPricingOptions = {},
        changedLineIds: Array<string | number> = [],
    ) {
        try {
            const { snapshot } = await runner.priceOrder(ctx, order, {
                changedLineIds,
                reason,
                options,
                promotions,
            });
            return goldenRecord(lines, snapshot);
        } catch (e: any) {
            return { error: String(e?.message ?? e) };
        }
    }

    it('prices every seeded placed order as the fixture says', async () => {
        const results: Record<string, unknown> = {};
        const standardRate = taxRateDefaultStandard.value;
        const reducedRate = taxRateDefaultReduced.value;
        for (const c of goldenCases().filter(g => SIZES.includes(g.lines))) {
            setTaxRounding(c.taxRounding);
            const ctx = createRequestContext({ pricesIncludeTax: c.pricesIncludeTax });
            const order = createGoldenOrder(ctx, c);
            const promotions = createPromotions(c.seed);
            const at = (reason: OrderPricingReason, options?: OrderPricingOptions, changed?: number[]) =>
                snapshotOf(ctx, order, c.lines, promotions, reason, options, changed);
            const store = (reason: OrderPricingReason) =>
                runner.priceAndStore(ctx, order, { changedLineIds: [], reason, options: {}, promotions });
            const result: Record<string, unknown> = {};
            await store('cart');
            result.checkout = await at('checkout');
            await store('checkout');
            order.orderPlacedAt = new Date('2026-01-01T00:00:00Z');
            order.lines.forEach(line => (line.orderPlacedQuantity = line.quantity));
            taxRateDefaultStandard.value = 21;
            taxRateDefaultReduced.value = 12;
            try {
                result.recalculation = await at('recalculation');
                result.recalculateTax = await at('recalculation', { recalculateTax: true });
                result.frozen = await at('recalculation', { freezePromotions: true });
                const line = order.lines[0];
                // Priced again at a new list price, through the OrderItemPriceCalculationStrategy.
                line.productVariant = {
                    listPrice: line.listPrice + 100,
                    listPriceIncludesTax: line.listPriceIncludesTax,
                } as any;
                line.quantity = line.quantity > 1 ? line.quantity - 1 : line.quantity + 1;
                const changed = [line.id as number];
                result.modification = await at(
                    'modification',
                    { freezePromotions: true, recalculateShipping: false },
                    changed,
                );
                result.modificationRetested = await at('modification', {}, changed);
            } finally {
                taxRateDefaultStandard.value = standardRate;
                taxRateDefaultReduced.value = reducedRate;
            }
            results[c.name] = result;
        }
        if (process.env.UPDATE_PRICING_GOLDEN) {
            writeFileSync(FIXTURE, JSON.stringify(results, null, 1) + '\n');
        }
        const expected = JSON.parse(readFileSync(FIXTURE, 'utf-8'));
        expect(Object.keys(results)).toEqual(Object.keys(expected));
        for (const name of Object.keys(expected)) {
            expect(results[name], name).toEqual(expected[name]);
        }
    }, 120_000);
});
