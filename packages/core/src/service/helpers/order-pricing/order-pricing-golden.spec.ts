import { createHash } from 'crypto';
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { beforeAll, describe, expect, it } from 'vitest';

import { pricingRunTotals, rateTaxAmounts } from '../../../common/order-pricing/group-rounded-tax';
import { PromotionItemAction } from '../../../config';
import { MockConfigService } from '../../../config/config.service.mock';
import { OrderTaxRounding } from '../../../config/tax/order-tax-rounding';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';
import {
    condition,
    createGoldenOrder,
    createPromotions,
    description,
    FULL_SNAPSHOT_MAX_LINES,
    goldenCases,
    promotion,
} from '../../../testing/order-pricing-golden-orders';
import { createOrderPricingTestModule } from '../../../testing/order-pricing-test-module';
import { createRequestContext } from '../../../testing/order-test-utils';

import { OrderPricingRunner } from './order-pricing-runner';
import { OrderPricingStepDeps } from './order-pricing-steps';

/**
 * Prices seeded orders and compares each price snapshot with the committed fixture, so that a
 * change to the speed of a pricing run can't change its results. Orders of up to 5 lines are
 * compared in full, larger ones by the hash of their snapshot. `UPDATE_PRICING_GOLDEN=1` writes the
 * fixture again; do that only for a change that is meant to change prices.
 */
const FIXTURE = path.join(__dirname, 'fixtures', 'order-pricing-golden.json');

describe('order pricing golden snapshots', () => {
    let runner: OrderPricingRunner;
    let config: MockConfigService;
    let setTaxRounding: (taxRounding: OrderTaxRounding) => void;

    beforeAll(async () => {
        ({ runner, config, setTaxRounding } = await createOrderPricingTestModule());
    });

    it('prices every seeded order as the fixture says', async () => {
        const results: Record<string, unknown> = {};
        for (const c of goldenCases()) {
            setTaxRounding(c.taxRounding);
            const ctx = createRequestContext({ pricesIncludeTax: c.pricesIncludeTax });
            const order = createGoldenOrder(ctx, c);
            const run = { changedLineIds: [], reason: 'cart' as const, options: {} };
            const promotions = createPromotions(c.seed);
            // The first run prices the new order, the second prices it again as stored.
            const { snapshot: first } = await runner.priceOrder(ctx, order, { ...run, promotions });
            await runner.priceAndStore(ctx, order, { ...run, promotions });
            const { snapshot: again } = await runner.priceOrder(ctx, order, { ...run, promotions });
            const json = JSON.parse(
                JSON.stringify({ first, again }, (key, value) =>
                    key === 'promotions' ? (value as Promotion[]).map(p => p.id) : value,
                ),
            );
            results[c.name] =
                c.lines <= FULL_SNAPSHOT_MAX_LINES
                    ? json
                    : {
                          totalWithTax: json.again.totalWithTax,
                          sha256: createHash('sha256').update(JSON.stringify(json)).digest('hex'),
                      };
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

    it('updates the totals over consecutive changes to single lines as a full recalculation does', async () => {
        const deps = (config.orderOptions.orderPricingStrategy as any).stepDeps as OrderPricingStepDeps;
        const recalculate = deps.recalculateTotals;
        const state = (totals: number[], taxLines: unknown[]) => JSON.stringify({ totals, taxLines });
        const parts = (order: Order) => [...order.lines, ...order.shippingLines, ...order.surcharges];
        // The totals and tax lines of a detached copy of the order's parts, which share no cache
        // with them and is never written back, so the partial updates build on each other.
        const reference = (order: Order, rounding: OrderTaxRounding) => {
            const copy = new Order({
                lines: order.lines.map(
                    l =>
                        new OrderLine({
                            listPrice: l.listPrice,
                            listPriceIncludesTax: l.listPriceIncludesTax,
                            quantity: l.quantity,
                            orderPlacedQuantity: l.orderPlacedQuantity,
                            quotedLinePrice: l.quotedLinePrice,
                            quotedQuantity: l.quotedQuantity,
                            adjustments: structuredClone(l.adjustments),
                            taxLines: structuredClone(l.taxLines),
                            charges: structuredClone(l.charges),
                        }),
                ),
                shippingLines: order.shippingLines.map(
                    sl =>
                        new ShippingLine({
                            listPrice: sl.listPrice,
                            listPriceIncludesTax: sl.listPriceIncludesTax,
                            adjustments: structuredClone(sl.adjustments),
                            taxLines: structuredClone(sl.taxLines),
                        }),
                ),
                surcharges: order.surcharges.map(
                    sc =>
                        new Surcharge({
                            listPrice: sc.listPrice,
                            listPriceIncludesTax: sc.listPriceIncludesTax,
                            taxLines: structuredClone(sc.taxLines),
                        }),
                ),
            });
            const totals = pricingRunTotals(copy, rounding);
            const amounts = rateTaxAmounts(copy, rounding);
            return state(
                [totals.subTotal, totals.subTotalWithTax, totals.shipping, totals.shippingWithTax],
                parts(copy).map(part => amounts.get(part)),
            );
        };
        const current = (order: Order) =>
            state(
                [order.subTotal, order.subTotalWithTax, order.shipping, order.shippingWithTax],
                parts(order).map(part => part.taxLines),
            );
        // Two more item promotions on every line, so a line changes again within a run of
        // partial updates.
        const always = condition('always', () => true);
        const stackedItemPromotions = [3, 7].map((amount, i) =>
            promotion(
                11 + i,
                always,
                new PromotionItemAction({
                    code: `item_fixed_${amount}`,
                    description,
                    args: {},
                    execute: () => -amount,
                }),
            ),
        );
        let taxRounding: OrderTaxRounding = 'line';
        let lastChanged: OrderLine | undefined;
        let sameLineAgain = 0;
        let streak = 0;
        let longestStreak = 0;
        let checkedBeforeFull = 0;
        deps.recalculateTotals = (order, changedLine) => {
            if (!changedLine && streak > 0) {
                // The end of a run of partial updates: compare before the full recalculation.
                expect(current(order)).toBe(reference(order, taxRounding));
                checkedBeforeFull++;
                streak = 0;
            }
            recalculate(order, changedLine);
            if (changedLine) {
                sameLineAgain += changedLine === lastChanged ? 1 : 0;
                lastChanged = changedLine;
                streak++;
                longestStreak = Math.max(longestStreak, streak);
                expect(current(order)).toBe(reference(order, taxRounding));
            }
        };
        try {
            for (const c of goldenCases().filter(g => g.lines <= 60)) {
                taxRounding = c.taxRounding;
                streak = 0;
                setTaxRounding(c.taxRounding);
                const ctx = createRequestContext({ pricesIncludeTax: c.pricesIncludeTax });
                const order = createGoldenOrder(ctx, c);
                const run = { changedLineIds: [], reason: 'cart' as const, options: {} };
                const promotions = [...createPromotions(c.seed), ...stackedItemPromotions];
                await runner.priceAndStore(ctx, order, { ...run, promotions });
            }
        } finally {
            deps.recalculateTotals = recalculate;
        }
        expect(sameLineAgain).toBeGreaterThan(20);
        expect(longestStreak).toBeGreaterThan(20);
        expect(checkedBeforeFull).toBeGreaterThan(10);
    }, 120_000);
});
