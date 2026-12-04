/* eslint-disable no-console */
/**
 * The cost of a pricing run of the `OrderPricingRunner` with `DefaultOrderPricingStrategy`
 * (working copy, six steps, snapshot and invariant checks), on its own (`priceOrder`) and with the
 * snapshot written to the order (`priceAndStore`). The baseline for OSS-1838.
 *
 * Each order has an item and an order promotion, 2 shipping lines and a surcharge, with mocked
 * services. It runs under core's `bench` target, not `test`:
 * `bunx nx run core:bench -- src/service/helpers/order-pricing/order-pricing.bench.ts`.
 * Set BENCH_OUT to write the numbers as JSON, BENCH_ITERATIONS to change the 1,000 runs per size,
 * BENCH_LINES to the sizes to run (such as `5,20`), and BENCH_PROFILE to a path prefix to write a
 * CPU profile of each size (`<prefix>-<size>.cpuprofile`).
 */
import { LanguageCode } from '@vendure/common/lib/generated-types';
import { writeFileSync } from 'fs';
import { Session } from 'inspector';
import { beforeAll, describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { PromotionItemAction, PromotionOrderAction } from '../../../config';
import { PromotionCondition } from '../../../config/promotion/promotion-condition';
import { Order } from '../../../entity/order/order.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';
import { createOrderPricingTestModule } from '../../../testing/order-pricing-test-module';
import {
    createOrder,
    createRequestContext,
    taxCategoryReduced,
    taxCategoryStandard,
} from '../../../testing/order-test-utils';

import { OrderPricingRunner } from './order-pricing-runner';

const ITERATIONS = Number(process.env.BENCH_ITERATIONS ?? 1000);
const SIZES = (process.env.BENCH_LINES ?? '5,20,200').split(',').map(Number);
const PROFILE = process.env.BENCH_PROFILE;

function stats(ms: number[]) {
    const sorted = [...ms].sort((a, b) => a - b);
    const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    const round = (n: number) => Math.round(n * 1000) / 1000;
    return { p50: round(at(0.5)), p95: round(at(0.95)) };
}

function createPromotions() {
    const always = new PromotionCondition({
        args: {},
        code: 'always',
        description: [{ languageCode: LanguageCode.en, value: '' }],
        check: () => true,
    });
    const itemPercent = new PromotionItemAction({
        code: 'item_percent',
        description: [{ languageCode: LanguageCode.en, value: '' }],
        args: {},
        execute: (ctx, line) => -line.unitPrice * 0.1,
    });
    const orderPercent = new PromotionOrderAction({
        code: 'order_percent',
        description: [{ languageCode: LanguageCode.en, value: '' }],
        args: {},
        execute: (ctx, o) => -o.subTotal * 0.05,
    });
    return [
        new Promotion({
            id: 1,
            name: '10% items',
            conditions: [{ code: always.code, args: [] }],
            promotionConditions: [always],
            actions: [{ code: itemPercent.code, args: [] }],
            promotionActions: [itemPercent],
        }),
        new Promotion({
            id: 2,
            name: '5% order',
            conditions: [{ code: always.code, args: [] }],
            promotionConditions: [always],
            actions: [{ code: orderPercent.code, args: [] }],
            promotionActions: [orderPercent],
        }),
    ];
}

function createBenchOrder(ctx: RequestContext, lineCount: number): Order {
    const order = createOrder({
        ctx,
        lines: Array.from({ length: lineCount }, (_, i) => ({
            listPrice: 199 + i * 37,
            taxCategory: i % 3 ? taxCategoryStandard : taxCategoryReduced,
            quantity: 1 + (i % 4),
        })),
    });
    order.id = 1;
    order.lines.forEach((line, i) => {
        line.id = i + 1;
        line.shippingLineId = i % 2 ? 1 : 2;
        line.adjustments = [];
    });
    order.shippingLines = [1, 2].map(
        id =>
            new ShippingLine({
                id,
                shippingMethodId: 'T_1',
                listPrice: 500,
                listPriceIncludesTax: false,
                adjustments: [],
                taxLines: [],
            }),
    );
    order.surcharges = [
        new Surcharge({
            id: 1,
            description: 'fee',
            sku: 'FEE',
            listPrice: 300,
            listPriceIncludesTax: false,
            taxLines: [{ description: 'VAT', taxRate: 20 }],
        }),
    ];
    return order;
}

describe('order pricing run', () => {
    let runner: OrderPricingRunner;

    beforeAll(async () => {
        ({ runner } = await createOrderPricingTestModule());
    });

    it('measures', async () => {
        const promotions = createPromotions();
        const results: Record<string, unknown> = {};
        for (const size of SIZES) {
            // No request, so the runner's request cache is off and every run prices.
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createBenchOrder(ctx, size);
            const run = { changedLineIds: [], reason: 'cart' as const, options: {}, promotions };
            // Warm up, and leave the order priced, with adjustments and tax lines, as a stored order is.
            for (let i = 0; i < 20; i++) {
                await runner.priceAndStore(ctx, order, run);
            }
            const session = PROFILE ? new Session() : undefined;
            const post = (method: string) =>
                new Promise<any>((resolve, reject) =>
                    session?.post(method, (err: Error | null, result: unknown) =>
                        err ? reject(err) : resolve(result),
                    ),
                );
            if (session) {
                session.connect();
                await post('Profiler.enable');
                await post('Profiler.start');
            }
            const price: number[] = [];
            const priceAndStore: number[] = [];
            for (let i = 0; i < ITERATIONS; i++) {
                let start = performance.now();
                const { snapshot } = await runner.priceOrder(ctx, order, run);
                price.push(performance.now() - start);
                start = performance.now();
                await runner.priceAndStore(ctx, order, run);
                priceAndStore.push(performance.now() - start);
                if (i === 0) {
                    // Pricing the stored order again gives its stored numbers.
                    expect(snapshot.totalWithTax).toBe(order.totalWithTax);
                }
            }
            if (session) {
                const { profile } = await post('Profiler.stop');
                writeFileSync(`${PROFILE}-${size}.cpuprofile`, JSON.stringify(profile));
                session.disconnect();
            }
            results[`${size} lines`] = { priceOrder: stats(price), priceAndStore: stats(priceAndStore) };
        }
        if (process.env.BENCH_OUT) {
            writeFileSync(process.env.BENCH_OUT, JSON.stringify(results, null, 2));
        }
        console.log(JSON.stringify(results, null, 2));
    }, 600_000);
});
