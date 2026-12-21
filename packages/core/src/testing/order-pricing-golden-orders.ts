import { LanguageCode } from '@vendure/common/lib/generated-types';
import { createHash } from 'crypto';

import { RequestContext } from '../api/common/request-context';
import { PromotionItemAction, PromotionOrderAction, PromotionShippingAction } from '../config';
import { PromotionCondition } from '../config/promotion/promotion-condition';
import { OrderTaxRounding } from '../config/tax/order-tax-rounding';
import { Order } from '../entity/order/order.entity';
import { Promotion } from '../entity/promotion/promotion.entity';
import { ShippingLine } from '../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../entity/surcharge/surcharge.entity';
import { PricedCharge } from '../service/helpers/order-pricing/order-price-snapshot-types';

import { createOrder, taxCategoryReduced, taxCategoryStandard, taxCategoryZero } from './order-test-utils';

/**
 * The seeded orders and promotions of the golden pricing specs. Orders of up to
 * `FULL_SNAPSHOT_MAX_LINES` lines are compared in full, larger ones by the hash of their snapshot.
 */
export const FULL_SNAPSHOT_MAX_LINES = 5;
const SIZES = [1, 2, 3, 5, 8, 13, 20, 60, 200];

/** A small seeded PRNG (Park-Miller), so the orders are the same on every run. */
export function random(seed: number) {
    let state = seed % 2147483647 || 1;
    const next = () => {
        state = (state * 16807) % 2147483647;
        return (state - 1) / 2147483646;
    };
    return {
        next,
        int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
        chance: (p: number) => next() < p,
    };
}

export const description = [{ languageCode: LanguageCode.en, value: '' }];

export function condition(code: string, check: (order: Order) => boolean) {
    return new PromotionCondition({ args: {}, code, description, check: (ctx, order) => check(order) });
}

export function promotion(id: number, cond: PromotionCondition, action: any) {
    return new Promotion({
        id,
        name: `promotion ${id}`,
        conditions: [{ code: cond.code, args: [] }],
        promotionConditions: [cond],
        actions: [{ code: action.code, args: [] }],
        promotionActions: [action],
    });
}

export interface GoldenCase {
    name: string;
    seed: number;
    lines: number;
    pricesIncludeTax: boolean;
    taxRounding: OrderTaxRounding;
}

export function goldenCases(): GoldenCase[] {
    const cases: GoldenCase[] = [];
    let seed = 1;
    for (const lines of SIZES) {
        for (const taxRounding of ['line', 'rate-group'] as const) {
            for (const pricesIncludeTax of [false, true]) {
                const name = `${lines} lines, ${pricesIncludeTax ? 'gross' : 'net'}, ${taxRounding}`;
                cases.push({ name, seed: seed++, lines, pricesIncludeTax, taxRounding });
            }
        }
    }
    return cases;
}

export function createPromotions(seed: number): Promotion[] {
    const rnd = random(seed * 7919);
    const always = condition('always', () => true);
    // Reads the subTotal, so it sees every adjustment that came before it.
    const threshold = rnd.int(1000, 30000);
    const minimum = condition('minimum', order => order.subTotal >= threshold);
    const itemPercent = rnd.int(5, 30);
    const promotions: Promotion[] = [];
    if (rnd.chance(0.8)) {
        promotions.push(
            promotion(
                1,
                rnd.chance(0.5) ? always : minimum,
                new PromotionItemAction({
                    code: 'item_percent',
                    description,
                    args: {},
                    execute: (ctx, line) => (-line.unitPrice * itemPercent) / 100,
                }),
            ),
        );
    }
    if (rnd.chance(0.5)) {
        const fixed = rnd.int(1, 150);
        promotions.push(
            promotion(
                2,
                always,
                new PromotionItemAction({
                    code: 'item_fixed',
                    description,
                    args: {},
                    execute: (ctx, line) => (Number(line.id) % 2 ? -fixed : 0),
                }),
            ),
        );
    }
    const orderPercent = rnd.int(1, 15);
    if (rnd.chance(0.7)) {
        promotions.push(
            promotion(
                3,
                rnd.chance(0.5) ? always : minimum,
                new PromotionOrderAction({
                    code: 'order_percent',
                    description,
                    args: {},
                    execute: (ctx, order) => (-order.subTotal * orderPercent) / 100,
                }),
            ),
        );
    }
    if (rnd.chance(0.4)) {
        const fixed = rnd.int(1, 2000);
        promotions.push(
            promotion(
                4,
                minimum,
                new PromotionOrderAction({
                    code: 'order_fixed',
                    description,
                    args: {},
                    execute: () => -fixed,
                }),
            ),
        );
    }
    if (rnd.chance(0.5)) {
        const shippingPercent = rnd.int(10, 100);
        promotions.push(
            promotion(
                5,
                minimum,
                new PromotionShippingAction({
                    code: 'shipping_percent',
                    description,
                    args: {},
                    execute: (ctx, shippingLine) => (-shippingLine.price * shippingPercent) / 100,
                }),
            ),
        );
    }
    return promotions;
}

function charge(rnd: ReturnType<typeof random>, ownTax: boolean): PricedCharge {
    const amount = rnd.int(10, 500);
    return {
        adjustmentSource: ownTax ? 'deposit' : 'eco-fee',
        description: ownTax ? 'Deposit' : 'Eco fee',
        amount,
        amountWithTax: Math.round(amount * 1.1),
        ...(ownTax ? { taxLines: [{ description: 'Deposit VAT', taxRate: 7, amount: 0 }] } : {}),
    };
}

export function createGoldenOrder(ctx: RequestContext, c: GoldenCase): Order {
    const rnd = random(c.seed);
    const categories = [taxCategoryStandard, taxCategoryReduced, taxCategoryZero];
    const order = createOrder({
        ctx,
        lines: Array.from({ length: c.lines }, () => ({
            listPrice: rnd.int(1, 20000),
            taxCategory: categories[rnd.int(0, 2)],
            quantity: rnd.int(1, 5),
        })),
    });
    order.id = c.seed;
    const shippingLineCount = rnd.int(0, 2);
    order.lines.forEach((line, i) => {
        line.id = i + 1;
        line.shippingLineId = shippingLineCount ? 1 + (i % shippingLineCount) : undefined;
        if (rnd.chance(0.15)) {
            // A line priced in the other tax basis than the store's.
            line.listPriceIncludesTax = !line.listPriceIncludesTax;
        }
        if (rnd.chance(0.15)) {
            // A quoted line, as OrderPricingInput.linePrices quotes one.
            line.quotedLinePrice = Math.max(1, line.listPrice * line.quantity - rnd.int(1, 99));
            line.quotedQuantity = line.quantity;
        }
        const charges: PricedCharge[] = [];
        if (rnd.chance(0.15)) {
            charges.push(charge(rnd, true));
        }
        if (rnd.chance(0.15)) {
            charges.push(charge(rnd, false));
        }
        line.charges = charges;
    });
    order.shippingLines = Array.from(
        { length: shippingLineCount },
        (_, i) =>
            new ShippingLine({
                id: i + 1,
                shippingMethodId: 'T_1',
                listPrice: rnd.int(0, 1500),
                listPriceIncludesTax: ctx.requireMarket().pricesIncludeTax,
                adjustments: [],
                taxLines: [],
            }),
    );
    order.surcharges = Array.from(
        { length: rnd.int(0, 2) },
        (_, i) =>
            new Surcharge({
                id: i + 1,
                description: `fee ${i + 1}`,
                sku: `FEE${i + 1}`,
                listPrice: rnd.int(-500, 800),
                listPriceIncludesTax: rnd.chance(0.5),
                taxLines: [{ description: 'VAT', taxRate: rnd.chance(0.5) ? 20 : 10 }],
            }),
    );
    return order;
}

/**
 * A snapshot as the golden fixtures hold it: the Promotions as their ids, and in full for a small
 * order or as a hash for a large one.
 */
export function goldenRecord(lines: number, value: unknown): unknown {
    const json = JSON.parse(
        JSON.stringify(value, (key, v) => (key === 'promotions' ? (v as Promotion[]).map(p => p.id) : v)),
    );
    return lines <= FULL_SNAPSHOT_MAX_LINES
        ? json
        : { sha256: createHash('sha256').update(JSON.stringify(json)).digest('hex') };
}
