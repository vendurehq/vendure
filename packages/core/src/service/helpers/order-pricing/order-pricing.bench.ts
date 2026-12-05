/* eslint-disable no-console */
/**
 * The cost of a pricing run of the `OrderPricingRunner` with `DefaultOrderPricingStrategy`
 * (working copy, six steps, snapshot and invariant checks), on its own (`priceOrder`) and with the
 * snapshot written to the order (`priceAndStore`). The baseline for OSS-1838.
 *
 * Each order has an item and an order promotion, 2 shipping lines and a surcharge, with mocked
 * services. It runs under core's `bench` target, not `test`:
 * `bunx nx run core:bench -- src/service/helpers/order-pricing/order-pricing.bench.ts`.
 * Set BENCH_OUT to write the numbers as JSON, and BENCH_ITERATIONS to change the 1,000 runs per size.
 */
import { Test } from '@nestjs/testing';
import { LanguageCode } from '@vendure/common/lib/generated-types';
import { writeFileSync } from 'fs';
import { beforeAll, describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { Injector } from '../../../common/injector';
import { PromotionItemAction, PromotionOrderAction } from '../../../config';
import { ensureConfigLoaded } from '../../../config/config-helpers';
import { ConfigService } from '../../../config/config.service';
import { MockConfigService } from '../../../config/config.service.mock';
import { DefaultOrderPricingStrategy } from '../../../config/order/default-order-pricing-strategy';
import { PromotionCondition } from '../../../config/promotion/promotion-condition';
import { DefaultOrderTaxCalculationStrategy } from '../../../config/tax/default-order-tax-calculation-strategy';
import { DefaultTaxLineCalculationStrategy } from '../../../config/tax/default-tax-line-calculation-strategy';
import { DefaultTaxZoneStrategy } from '../../../config/tax/default-tax-zone-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Order } from '../../../entity/order/order.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';
import { EventBus } from '../../../event-bus/event-bus';
import {
    createOrder,
    createRequestContext,
    MockTaxRateService,
    taxCategoryReduced,
    taxCategoryStandard,
} from '../../../testing/order-test-utils';
import { ProductVariantService } from '../../services/product-variant.service';
import { ShippingMethodService } from '../../services/shipping-method.service';
import { TaxRateService } from '../../services/tax-rate.service';
import { ZoneService } from '../../services/zone.service';
import { ListQueryBuilder } from '../list-query-builder/list-query-builder';
import { OrderCalculator } from '../order-calculator/order-calculator';
import { ShippingCalculator } from '../shipping-calculator/shipping-calculator';

import { OrderPricingRunner } from './order-pricing-runner';

const ITERATIONS = Number(process.env.BENCH_ITERATIONS ?? 1000);
const SIZES = [5, 20, 200];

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
        await ensureConfigLoaded();
        const module = await Test.createTestingModule({
            providers: [
                // The default strategy reads the tax target helpers from it.
                OrderCalculator,
                OrderPricingRunner,
                { provide: TransactionalConnection, useValue: {} },
                RequestContextCacheService,
                { provide: TaxRateService, useClass: MockTaxRateService },
                { provide: ShippingCalculator, useValue: { getEligibleShippingMethods: () => [] } },
                {
                    provide: ShippingMethodService,
                    useValue: {
                        findOne: (ctx: RequestContext) => ({
                            id: 'T_1',
                            test: () => true,
                            applyQuotes: () => [
                                {
                                    price: 500,
                                    priceIncludesTax: ctx.requireMarket().pricesIncludeTax,
                                    taxRate: 20,
                                },
                            ],
                        }),
                    },
                },
                { provide: ProductVariantService, useValue: {} },
                { provide: ListQueryBuilder, useValue: {} },
                { provide: ConfigService, useClass: MockConfigService },
                { provide: EventBus, useValue: { publish: () => ({}) } },
                { provide: ZoneService, useValue: { getAllWithMembers: () => [] } },
            ],
        }).compile();
        runner = module.get(OrderPricingRunner);
        const config = module.get<ConfigService, MockConfigService>(ConfigService);
        config.taxOptions = {
            taxZoneStrategy: new DefaultTaxZoneStrategy(),
            taxLineCalculationStrategy: new DefaultTaxLineCalculationStrategy(),
            orderTaxCalculationStrategy: new DefaultOrderTaxCalculationStrategy(),
        };
        const strategy = new DefaultOrderPricingStrategy();
        await strategy.init(new Injector(module));
        (config.orderOptions as any).orderPricingStrategy = strategy;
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
            results[`${size} lines`] = { priceOrder: stats(price), priceAndStore: stats(priceAndStore) };
        }
        if (process.env.BENCH_OUT) {
            writeFileSync(process.env.BENCH_OUT, JSON.stringify(results, null, 2));
        }
        console.log(JSON.stringify(results, null, 2));
    }, 600_000);
});
