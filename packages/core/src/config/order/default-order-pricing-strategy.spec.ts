/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { ModuleRef } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AdjustmentType, LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { Injector } from '../../common/injector';
import { recordLoadedLinePrice } from '../../common/order-pricing/loaded-line-price';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Market } from '../../entity/market/market.entity';
import { Order } from '../../entity/order/order.entity';
import { Promotion } from '../../entity/promotion/promotion.entity';
import { ShippingLine } from '../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../entity/surcharge/surcharge.entity';
import { Zone } from '../../entity/zone/zone.entity';
import { EventBus } from '../../event-bus/event-bus';
import { ListQueryBuilder } from '../../service/helpers/list-query-builder/list-query-builder';
import { readStoredPriceResult } from '../../service/helpers/order-pricing/order-cancellation';
import { storeOrderPriceSnapshot } from '../../service/helpers/order-pricing/order-price-snapshot';
import { OrderPricingRunner } from '../../service/helpers/order-pricing/order-pricing-runner';
import { OrderTaxTargetResolver } from '../../service/helpers/order-pricing/order-tax-target-resolver';
import { ShippingCalculator } from '../../service/helpers/shipping-calculator/shipping-calculator';
import { ProductVariantService } from '../../service/services/product-variant.service';
import { SellerService } from '../../service/services/seller.service';
import { ShippingMethodService } from '../../service/services/shipping-method.service';
import { TaxRateService } from '../../service/services/tax-rate.service';
import { ZoneService } from '../../service/services/zone.service';
import {
    createOrder,
    createRequestContext,
    mockShippingCalculator,
    MockTaxRateService,
    taxCategoryReduced,
    taxCategoryStandard,
} from '../../testing/order-test-utils';
import { ensureConfigLoaded } from '../config-helpers';
import { ConfigService } from '../config.service';
import { MockConfigService } from '../config.service.mock';
import { Logger } from '../logger/vendure-logger';
import {
    PromotionItemAction,
    PromotionOrderAction,
    PromotionShippingAction,
} from '../promotion/promotion-action';
import { PromotionCondition } from '../promotion/promotion-condition';
import { composeStrategy } from '../strategy-layer/compose-strategy';
import { StrategyLayer } from '../strategy-layer/strategy-layer';
import { defaultTaxCountryCode } from '../tax/default-tax-country-code';
import { DefaultTaxLineCalculationStrategy } from '../tax/default-tax-line-calculation-strategy';
import { DefaultTaxZoneStrategy } from '../tax/default-tax-zone-strategy';
import { OrderTaxRounding } from '../tax/order-tax-rounding';
import { OrderTaxLinesResult } from '../tax/tax-line-calculation-strategy';
import { TaxOrigin } from '../tax/tax-zone-strategy';

import { DefaultOrderPricingStrategy } from './default-order-pricing-strategy';
import { EstimateOnErrorLayer } from './estimate-on-error-layer';
import {
    ExternalLinePrice,
    OrderPricingInput,
    OrderPricingOptions,
    OrderPricingStrategy,
} from './order-pricing-strategy';

describe('DefaultOrderPricingStrategy', () => {
    let runner: OrderPricingRunner;
    let config: MockConfigService;
    let injector: Injector;
    /** What the test ShippingMethod quotes. */
    let shippingQuote = { price: 500, taxRate: 20 };
    /** The tax origin country of each Seller, by id, as SellerService gives it. */
    const sellerOrigins = new Map<string, string>();

    beforeAll(async () => {
        await ensureConfigLoaded();
        const module = await Test.createTestingModule({
            providers: [
                OrderTaxTargetResolver,
                OrderPricingRunner,
                { provide: TransactionalConnection, useValue: {} },
                RequestContextCacheService,
                { provide: TaxRateService, useClass: MockTaxRateService },
                { provide: ShippingCalculator, useValue: mockShippingCalculator() },
                {
                    provide: ShippingMethodService,
                    useValue: {
                        findOne: (ctx: RequestContext) => ({
                            id: 'T_1',
                            test: () => true,
                            applyQuotes: () => [
                                { ...shippingQuote, priceIncludesTax: ctx.requireMarket().pricesIncludeTax },
                            ],
                        }),
                    },
                },
                { provide: ProductVariantService, useValue: {} },
                {
                    provide: SellerService,
                    useValue: {
                        getTaxOrigin: (ctx: RequestContext, sellerId: ID) =>
                            Promise.resolve({ sellerId, countryCode: sellerOrigins.get(String(sellerId)) }),
                    },
                },
                { provide: ListQueryBuilder, useValue: {} },
                { provide: ConfigService, useClass: MockConfigService },
                { provide: EventBus, useValue: { publish: () => ({}) } },
                { provide: ZoneService, useValue: { getAllWithMembers: () => [] } },
            ],
        }).compile();
        runner = module.get(OrderPricingRunner);
        config = module.get<ConfigService, MockConfigService>(ConfigService);
        injector = new Injector(module.get(ModuleRef));
        const strategy = new DefaultOrderPricingStrategy();
        await strategy.init(injector);
        (config.orderOptions as any).orderPricingStrategy = strategy;
    });

    beforeEach(() => {
        setTax();
        shippingQuote = { price: 500, taxRate: 20 };
    });

    function setTax(
        taxRounding: OrderTaxRounding = 'line',
        lineTax: DefaultTaxLineCalculationStrategy = new DefaultTaxLineCalculationStrategy(),
    ) {
        config.taxOptions = {
            taxZoneStrategy: new DefaultTaxZoneStrategy(),
            taxLineCalculationStrategy: lineTax,
            taxRounding,
        };
    }

    /** A TaxLineCalculationStrategy whose calculateOrderTaxLines returns the given tax per part. */
    function strategyTax(tax: (order: Order) => OrderTaxLinesResult): DefaultTaxLineCalculationStrategy {
        const strategy = new DefaultTaxLineCalculationStrategy();
        (strategy as any).calculateOrderTaxLines = (ctx: RequestContext, order: Order) =>
            Promise.resolve(tax(order));
        return strategy;
    }

    const vat = (amount: number) => [{ description: 'VAT', taxRate: 20, amount }];

    const always = new PromotionCondition({
        args: {},
        code: 'always',
        description: [{ languageCode: LanguageCode.en, value: '' }],
        check: () => true,
    });

    function itemPromotion(percent: number) {
        const action = new PromotionItemAction({
            code: 'item_percent',
            description: [{ languageCode: LanguageCode.en, value: '' }],
            args: {},
            execute: (ctx, line) => (-line.unitPrice * percent) / 100,
        });
        return new Promotion({
            id: 1,
            name: `${percent}% items`,
            conditions: [{ code: always.code, args: [] }],
            promotionConditions: [always],
            actions: [{ code: action.code, args: [] }],
            promotionActions: [action],
        });
    }

    function orderPromotion(percent: number, condition: PromotionCondition<any, string, any> = always) {
        const action = new PromotionOrderAction({
            code: 'order_percent',
            description: [{ languageCode: LanguageCode.en, value: '' }],
            args: {},
            execute: (ctx, o) => (-o.subTotal * percent) / 100,
        });
        return new Promotion({
            id: 2,
            name: `${percent}% order`,
            conditions: [{ code: condition.code, args: [] }],
            promotionConditions: [condition],
            actions: [{ code: action.code, args: [] }],
            promotionActions: [action],
        });
    }

    function testOrder(
        ctx: RequestContext,
        lines: Array<{ listPrice: number; quantity?: number; includesTax?: boolean; reduced?: boolean }>,
        withShipping = true,
    ): Order {
        const order = createOrder({
            ctx,
            lines: lines.map(l => ({
                listPrice: l.listPrice,
                taxCategory: l.reduced ? taxCategoryReduced : taxCategoryStandard,
                quantity: l.quantity ?? 1,
            })),
        });
        order.id = 1;
        order.lines.forEach((line, i) => {
            line.id = i + 1;
            if (lines[i].includesTax != null) {
                line.listPriceIncludesTax = lines[i].includesTax;
            }
            line.shippingLineId = withShipping ? 1 : undefined;
        });
        order.shippingLines = withShipping
            ? [
                  new ShippingLine({
                      id: 1,
                      shippingMethodId: 'T_1',
                      listPrice: 500,
                      listPriceIncludesTax: ctx.requireMarket().pricesIncludeTax,
                      adjustments: [],
                      taxLines: [],
                  }),
              ]
            : [];
        return order;
    }

    // A `split` run keeps the list prices that a test sets on the lines: `reason: 'split'`.
    const run = (promotions: Promotion[], options: OrderPricingOptions = {}) => ({
        changedLineIds: [],
        reason: 'cart' as const,
        options,
        promotions,
    });

    /**
     * The configured OrderPricingStrategy in a layer that passes it the given line prices, as a
     * layer over an external system does.
     */
    const erpLayer = (linePrices: ExternalLinePrice[] | undefined): OrderPricingStrategy => {
        const inner = config.orderOptions.orderPricingStrategy!;
        return Object.assign(Object.create(inner), {
            priceOrder: (ctx: RequestContext, input: OrderPricingInput) =>
                inner.priceOrder(ctx, { ...input, linePrices }),
        });
    };

    async function v3(ctx: RequestContext, order: Order, promotions: Promotion[]) {
        await runner.priceAndStore(ctx, order, { ...run(promotions), reason: 'split' });
        return order;
    }

    it('gives the totals of v3 for the default config, net and gross channels', async () => {
        for (const pricesIncludeTax of [false, true]) {
            const ctx = createRequestContext({ pricesIncludeTax });
            const promotions = [itemPromotion(10), orderPromotion(5)];
            const lines = [
                { listPrice: 1999, quantity: 2 },
                { listPrice: 499, quantity: 3, reduced: true },
            ];
            const { snapshot } = await runner.priceOrder(ctx, testOrder(ctx, lines), run(promotions));
            const legacy = await v3(ctx, testOrder(ctx, lines), promotions);
            expect(snapshot.subTotal).toBe(legacy.subTotal);
            expect(snapshot.subTotalWithTax).toBe(legacy.subTotalWithTax);
            expect(snapshot.shippingWithTax).toBe(legacy.shippingWithTax);
            expect(snapshot.totalWithTax).toBe(legacy.totalWithTax);
        }
    });

    it('uses its stepStrategies instead of the configured ones, and initializes them', async () => {
        const ctx = createRequestContext({ pricesIncludeTax: false });
        const configured = new DefaultTaxLineCalculationStrategy();
        const configuredCalculate = vi.spyOn(configured, 'calculate');
        setTax('line', configured);
        const replacement = new DefaultTaxLineCalculationStrategy();
        const replacementCalculate = vi.spyOn(replacement, 'calculate');
        const init = vi.fn();
        (replacement as any).init = init;
        const strategy = new DefaultOrderPricingStrategy({
            stepStrategies: { taxLineCalculationStrategy: replacement },
        });
        await strategy.init(injector);
        expect(init).toHaveBeenCalledTimes(1);

        const { snapshot } = await runner.priceOrder(
            ctx,
            testOrder(ctx, [{ listPrice: 1000 }]),
            run([]),
            strategy,
        );
        expect(replacementCalculate).toHaveBeenCalled();
        expect(configuredCalculate).not.toHaveBeenCalled();
        expect(snapshot.lines[0].taxLines[0].amount).toBe(200);
    });

    describe('the lines of Sellers', () => {
        /** Taxes a Seller's lines in the country of its origin, as a marketplace strategy can. */
        class OriginTaxZoneStrategy extends DefaultTaxZoneStrategy {
            determineTaxCountryCode(
                ctx: RequestContext,
                market: Market,
                activeTaxZone: Zone,
                order?: Order,
                origin?: TaxOrigin,
            ) {
                return origin ? origin.countryCode : defaultTaxCountryCode(market, activeTaxZone, order);
            }
        }

        // Country XC has a 19% standard rate; the zone rate is 20%
        const lineRates = (snapshot: { lines: Array<{ taxLines: Array<{ taxRate: number }> }> }) =>
            snapshot.lines.map(line => line.taxLines.map(taxLine => taxLine.taxRate));

        function sellerOrder(ctx: RequestContext, sellerIds: Array<number | null>): Order {
            const order = testOrder(
                ctx,
                sellerIds.map(() => ({ listPrice: 1000 })),
            );
            order.lines.forEach((line, i) => (line.sellerId = sellerIds[i]));
            return order;
        }

        beforeEach(() => {
            config.taxOptions.taxZoneStrategy = new OriginTaxZoneStrategy();
            sellerOrigins.clear();
        });

        it("taxes a Seller's line from its origin, and the shop's line in the same Order from the Order's target", async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            sellerOrigins.set('5', 'XC');
            const { snapshot } = await runner.priceOrder(ctx, sellerOrder(ctx, [null, 5]), run([]));
            expect(lineRates(snapshot)).toEqual([[20], [19]]);
        });

        it('taxes the line of a Seller with no country at the zone rate', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const { snapshot } = await runner.priceOrder(ctx, sellerOrder(ctx, [null, 5]), run([]));
            expect(lineRates(snapshot)).toEqual([[20], [20]]);
        });

        it('stores the tax target of each Seller with lines on the Order', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            sellerOrigins.set('5', 'XC');
            const order = sellerOrder(ctx, [5, null, 6]);
            await runner.priceAndStore(ctx, order, run([]));
            expect(order.sellerTaxTargets).toEqual([
                { sellerId: 5, taxZoneId: order.taxZoneId, taxCountryCode: 'XC' },
                { sellerId: 6, taxZoneId: order.taxZoneId, taxCountryCode: '' },
            ]);
            // A Seller with no lines left is forgotten
            order.lines = order.lines.filter(line => line.sellerId !== 6);
            await runner.priceAndStore(ctx, order, run([]));
            expect(order.sellerTaxTargets).toEqual([
                { sellerId: 5, taxZoneId: order.taxZoneId, taxCountryCode: 'XC' },
            ]);
        });

        it("on a placed Order, keeps the paid rates of a Seller's lines after the Seller's origin changed", async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            sellerOrigins.set('5', 'XC');
            const order = sellerOrder(ctx, [5, 5, null]);
            await runner.priceAndStore(ctx, order, { ...run([]), reason: 'split' });
            order.orderPlacedAt = new Date();
            order.lines.forEach(line => (line.orderPlacedQuantity = line.quantity));
            expect(order.lines.map(line => line.taxLines.map(t => t.taxRate))).toEqual([[19], [19], [20]]);
            // The Seller loses its origin after the Order was placed
            sellerOrigins.delete('5');
            // A modification of the shop's line leaves the Seller's paid rates alone
            const shopChange = await runner.priceOrder(ctx, order, {
                ...run([]),
                changedLineIds: [3],
                reason: 'split' as const,
            });
            expect(lineRates(shopChange.snapshot)).toEqual([[19], [19], [20]]);
            // A changed line of the Seller takes the Seller's current target; its other line keeps its rate
            const sellerChange = await runner.priceOrder(ctx, order, {
                ...run([]),
                changedLineIds: [1],
                reason: 'split' as const,
            });
            expect(lineRates(sellerChange.snapshot)).toEqual([[20], [19], [20]]);
        });
    });

    describe('EstimateOnErrorLayer', () => {
        class ErpLayer extends StrategyLayer.passThrough<OrderPricingStrategy>() {
            static priority = 500;
            static down = false;
            async priceOrder(ctx: RequestContext, input: OrderPricingInput) {
                if (ErpLayer.down) {
                    // A half-written answer, as a strategy that fails part of the way might leave it
                    input.order.lines[0].charges = [
                        {
                            adjustmentSource: 'ERP:DEPOSIT',
                            description: 'Deposit',
                            amount: 50,
                            amountWithTax: 50,
                        },
                    ];
                    input.order.lines[0].adjustments = [
                        {
                            adjustmentSource: 'ERP:DISCOUNT',
                            type: AdjustmentType.OTHER,
                            description: 'ERP discount',
                            amount: -100,
                            data: {},
                        },
                    ];
                    throw new Error('The ERP is not available');
                }
                const result = await this.inner.priceOrder(ctx, input);
                return { ...result, meta: { erp: 'document 1' } };
            }
        }

        let variants: any;
        beforeEach(() => {
            ErpLayer.down = true;
            variants = injector.get(ProductVariantService);
            variants.applyStorePriceAndTax = (v: any) => v;
            variants.calculateBuyerPriceForOrder = () => ({ price: 1240, priceIncludesTax: false });
        });
        afterEach(() => {
            delete variants.applyStorePriceAndTax;
            delete variants.calculateBuyerPriceForOrder;
        });

        async function layered(shouldEstimate: (error: unknown) => boolean = () => true) {
            const strategy = composeStrategy(
                EstimateOnErrorLayer.with({ shouldEstimate }),
                ErpLayer,
                new DefaultOrderPricingStrategy(),
            );
            await strategy.init?.(injector);
            return strategy;
        }

        function cart(ctx: RequestContext) {
            const order = testOrder(ctx, [{ listPrice: 999, quantity: 2 }]);
            order.code = 'ABC';
            order.pricingMeta = { erp: 'document 0', customer: 'K1' };
            return order;
        }

        it("prices a cart with Vendure's own steps as an estimate when the strategy inside fails", async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
            const { result, snapshot } = await runner.priceOrder(ctx, cart(ctx), run([]), await layered());
            expect(snapshot.status).toBe('estimate');
            // The error can name internal systems, so it goes to the log only
            expect(snapshot.problems).toEqual([
                {
                    code: 'PRICING_UNAVAILABLE',
                    message: 'The prices are an estimate, because the price service is unavailable',
                },
            ]);
            expect(snapshot.lines[0].linePrice).toBe(2480);
            expect(snapshot.lines[0].adjustments).toEqual([]);
            expect(snapshot.lines[0].charges).toEqual([]);
            expect(result.meta).toEqual({ erp: 'document 0', customer: 'K1' });
            expect(warn).toHaveBeenCalledWith(
                'Order ABC is priced as an estimate: The ERP is not available',
                'EstimateOnErrorLayer',
            );
            warn.mockRestore();
        });

        it('returns the answer of the strategy inside when it succeeds', async () => {
            ErpLayer.down = false;
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const { result, snapshot } = await runner.priceOrder(ctx, cart(ctx), run([]), await layered());
            expect(snapshot.status).toBe('final');
            expect(snapshot.problems).toBeUndefined();
            expect(result.meta).toEqual({ erp: 'document 1' });
        });

        it('throws the error for a placed Order, so its paid prices stay', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = cart(ctx);
            order.orderPlacedAt = new Date();
            await expect(runner.priceOrder(ctx, order, run([]), await layered())).rejects.toThrow(
                'The ERP is not available',
            );
        });

        it('throws the error when shouldEstimate returns false', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const strategy = await layered(error => !(error instanceof Error));
            await expect(runner.priceOrder(ctx, cart(ctx), run([]), strategy)).rejects.toThrow(
                'The ERP is not available',
            );
        });

        it('keeps the stored price of a line the strategy owns, so a free gift stays free', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
            const order = testOrder(ctx, [
                { listPrice: 999, quantity: 2 },
                { listPrice: 500, quantity: 1 },
            ]);
            order.code = 'ABC';
            const gift = order.lines[1];
            gift.pricingKey = 'free-goods:1';
            gift.adjustments = [
                {
                    adjustmentSource: 'ERP:FREE',
                    type: AdjustmentType.PROMOTION,
                    description: 'Free goods',
                    amount: -500,
                },
            ];
            const { snapshot } = await runner.priceOrder(ctx, order, run([]), await layered());
            warn.mockRestore();
            expect(snapshot.status).toBe('estimate');
            const giftLine = snapshot.lines.find(l => String(l.orderLineId) === String(gift.id));
            expect(giftLine?.linePrice).toBe(500);
            expect(giftLine?.adjustments.map(a => a.amount)).toEqual([-500]);
            expect(giftLine?.proratedLinePrice).toBe(0);
        });
    });

    // Review of #6139, finding 1
    it('prices an order-level promotion on lines whose prices come back net in a gross channel', async () => {
        const ctx = createRequestContext({ pricesIncludeTax: true });
        let seed = 7;
        const next = (max: number) => {
            seed = (seed * 48271) % 2147483647;
            return seed % max;
        };
        for (let i = 0; i < 100; i++) {
            const lines = Array.from({ length: 1 + next(4) }, () => ({
                listPrice: 100 + next(5000),
                quantity: 1 + next(3),
                includesTax: false,
                reduced: next(2) === 1,
            }));
            const order = testOrder(ctx, lines);
            const { snapshot } = await runner.priceOrder(ctx, order, run([orderPromotion(7)]));
            const shares = snapshot.lines.flatMap(l =>
                l.adjustments.filter(a => a.type === AdjustmentType.DISTRIBUTED_ORDER_PROMOTION),
            );
            expect(shares.length).toBeGreaterThan(0);
        }
    });

    // OSS-1823: every tax line of the working copy has an amount at every step of a price calculation
    describe('tax line amounts during a price calculation', () => {
        /** Records the tax line amounts of every part when calculateOrderTaxLines is called. */
        function recordingStrategy() {
            const seen: Array<{ amounts: number[]; tax: number }> = [];
            const strategy = strategyTax(o => {
                for (const line of o.lines) {
                    seen.push({
                        amounts: line.taxLines.map(t => t.amount),
                        tax: line.proratedLinePriceWithTax - line.proratedLinePrice,
                    });
                }
                for (const shippingLine of o.shippingLines) {
                    seen.push({
                        amounts: shippingLine.taxLines.map(t => t.amount),
                        tax: shippingLine.discountedPriceWithTax - shippingLine.discountedPrice,
                    });
                }
                return {
                    lines: o.lines.map(l => ({ orderLineId: l.id, taxLines: vat(1) })),
                    shippingLines: o.shippingLines.map(sl => ({ shippingLineId: sl.id, taxLines: vat(1) })),
                    surcharges: [],
                };
            });
            return { strategy, seen };
        }

        it('gives calculateOrderTaxLines the tax of each discounted part from its rates', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const { strategy, seen } = recordingStrategy();
            setTax(undefined, strategy);
            await runner.priceOrder(
                ctx,
                testOrder(ctx, [{ listPrice: 1000, quantity: 3 }]),
                run([itemPromotion(10)]),
            );
            expect(seen).toEqual([
                { amounts: [540], tax: 540 },
                { amounts: [100], tax: 100 },
            ]);
        });

        /** A promotion whose action records the amounts of the tax lines it is given. */
        function recordingPromotions() {
            const lineAmounts: number[][] = [];
            const shippingAmounts: number[][] = [];
            const item = new PromotionItemAction({
                code: 'record_line_tax',
                description: [{ languageCode: LanguageCode.en, value: '' }],
                args: {},
                execute: (_ctx, line) => {
                    lineAmounts.push(line.taxLines.map(t => t.amount));
                    return 0;
                },
            });
            const shipping = new PromotionShippingAction({
                code: 'record_shipping_tax',
                description: [{ languageCode: LanguageCode.en, value: '' }],
                args: {},
                execute: (_ctx, shippingLine) => {
                    shippingAmounts.push(shippingLine.taxLines.map(t => t.amount));
                    return 0;
                },
            });
            const promotion = (id: number, action: PromotionItemAction | PromotionShippingAction) =>
                new Promotion({
                    id,
                    name: `record ${id}`,
                    conditions: [{ code: always.code, args: [] }],
                    promotionConditions: [always],
                    actions: [{ code: action.code, args: [] }],
                    promotionActions: [action],
                });
            return {
                lineAmounts,
                shippingAmounts,
                linePromotion: promotion(3, item),
                shippingPromotion: promotion(4, shipping),
            };
        }

        it('gives a promotion action the tax lines with amounts', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const { lineAmounts, linePromotion } = recordingPromotions();
            await runner.priceOrder(
                ctx,
                testOrder(ctx, [{ listPrice: 1000, quantity: 3 }]),
                run([linePromotion]),
            );
            expect(lineAmounts).toEqual([[600]]);
        });

        it('gives a promotion action the tax of a line that an earlier promotion discounted', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const { lineAmounts, linePromotion } = recordingPromotions();
            await runner.priceOrder(
                ctx,
                testOrder(ctx, [{ listPrice: 1000, quantity: 3 }]),
                run([itemPromotion(10), linePromotion]),
            );
            // 10% off 3000 leaves 2700, taxed at 20%
            expect(lineAmounts).toEqual([[540]]);
        });

        // Review of #6206, finding 1
        it('gives a shipping promotion the tax of a shipping line that an earlier one discounted', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const { shippingAmounts, shippingPromotion } = recordingPromotions();
            const fixedShipping = new PromotionShippingAction({
                code: 'shipping_100_off',
                description: [{ languageCode: LanguageCode.en, value: '' }],
                args: {},
                execute: () => -100,
            });
            const discount = new Promotion({
                id: 5,
                name: '1.00 off shipping',
                conditions: [{ code: always.code, args: [] }],
                promotionConditions: [always],
                actions: [{ code: fixedShipping.code, args: [] }],
                promotionActions: [fixedShipping],
            });
            await runner.priceOrder(
                ctx,
                testOrder(ctx, [{ listPrice: 1000, quantity: 3 }]),
                run([discount, shippingPromotion]),
            );
            // 500 less 100 leaves 400, taxed at 20%
            expect(shippingAmounts).toEqual([[80]]);
        });

        it('rounds the amounts per rate group with rate-group tax rounding', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const { strategy, seen } = recordingStrategy();
            setTax('rate-group', strategy);
            await runner.priceOrder(
                ctx,
                testOrder(ctx, [{ listPrice: 333 }, { listPrice: 333 }, { listPrice: 333 }], false),
                run([]),
            );
            // 66.6 each: rounded per line that is 201, rounded once for the group it is 200.
            expect(seen.map(s => s.amounts[0])).toEqual([67, 67, 66]);
        });
    });

    // Review of #6139, finding 2
    describe('tax from calculateOrderTaxLines on a discounted line', () => {
        it('spreads the tax over the line price and the adjustment, keeping the net', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(
                undefined,
                strategyTax(o => ({
                    lines: o.lines.map(l => ({ orderLineId: l.id, taxLines: vat(150) })),
                    shippingLines: o.shippingLines.map(s => ({ shippingLineId: s.id, taxLines: vat(100) })),
                    surcharges: [],
                })),
            );
            const order = testOrder(ctx, [{ listPrice: 1000 }]);
            const { result } = await runner.priceOrder(ctx, order, run([itemPromotion(10)]));
            const [line] = result.lines;
            // Net 1000 and 900; the tax of 150 on 900 is 167 on 1000.
            expect(line.linePrice).toBe(1000);
            expect(line.linePriceWithTax).toBe(1167);
            expect(line.adjustments[0].amount).toBe(-100);
            expect(line.adjustments[0].amountWithTax).toBe(-117);
        });

        it('keeps every adjustment non-positive for a gross line with no tax (tax-exempt customer)', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: true });
            setTax(
                undefined,
                strategyTax(o => ({
                    lines: o.lines.map(l => ({ orderLineId: l.id, taxLines: vat(0) })),
                    shippingLines: o.shippingLines.map(s => ({ shippingLineId: s.id, taxLines: vat(0) })),
                    surcharges: [],
                })),
            );
            const order = testOrder(ctx, [{ listPrice: 1200 }]);
            const { result } = await runner.priceOrder(ctx, order, run([itemPromotion(10)]));
            const [line] = result.lines;
            expect(line.linePriceWithTax).toBe(1200);
            expect(line.linePrice).toBe(1200);
            for (const adjustment of line.adjustments) {
                expect(adjustment.amount).toBeLessThanOrEqual(0);
                expect(adjustment.amountWithTax).toBeLessThanOrEqual(0);
            }
        });

        it('keeps the rate tax on the line price of a line discounted to zero', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(
                undefined,
                strategyTax(o => ({
                    lines: o.lines.map(l => ({ orderLineId: l.id, taxLines: vat(0) })),
                    shippingLines: o.shippingLines.map(s => ({ shippingLineId: s.id, taxLines: vat(100) })),
                    surcharges: [],
                })),
            );
            const order = testOrder(ctx, [{ listPrice: 1000 }]);
            const { result } = await runner.priceOrder(ctx, order, run([itemPromotion(100)]));
            const [line] = result.lines;
            expect(line.linePrice).toBe(1000);
            expect(line.linePriceWithTax).toBe(1200);
            expect(line.adjustments[0].amount).toBe(-1000);
            expect(line.adjustments[0].amountWithTax).toBe(-1200);
        });

        // Review of #6139, finding 10
        it('throws when calculateOrderTaxLines leaves out a part or returns an unknown one', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(
                undefined,
                strategyTax(order => ({
                    lines: [{ orderLineId: 99, taxLines: vat(1) }],
                    shippingLines: order.shippingLines.map(s => ({
                        shippingLineId: s.id,
                        taxLines: vat(100),
                    })),
                    surcharges: [],
                })),
            );
            await expect(
                runner.priceOrder(ctx, testOrder(ctx, [{ listPrice: 1000 }]), run([])),
            ).rejects.toThrow(/OrderLine 99 is not on the Order.*OrderLine 1 has no tax lines/);
        });
    });

    // The tax amount cases of #5974 (tax amounts from an ERP)
    describe('tax amounts from calculateOrderTaxLines', () => {
        /**
         * An ERP answer: the given tax per order line (by id), and by default 101 for shipping and
         * 41 per surcharge.
         */
        function erp(lineTax: Record<string, number>, partTax = { shipping: 101, surcharge: 41 }) {
            const calls: number[] = [];
            const strategy = strategyTax(o => {
                calls.push(o.lines.length);
                return {
                    lines: o.lines.map(l => ({ orderLineId: l.id, taxLines: vat(lineTax[String(l.id)]) })),
                    shippingLines: o.shippingLines.map(sl => ({
                        shippingLineId: sl.id,
                        taxLines: vat(partTax.shipping),
                    })),
                    surcharges: (o.surcharges ?? []).map(sc => ({
                        surchargeId: sc.id,
                        taxLines: vat(partTax.surcharge),
                    })),
                };
            });
            return { strategy, calls };
        }

        const depositTax = (amount: number) => [{ description: 'Deposit VAT', taxRate: 7, amount }];

        /**
         * A placed order of lines of 3 units, priced and stored with an ERP that answered the given
         * tax amounts. The test's tax strategy is restored afterwards.
         */
        async function placedOrder(
            ctx: RequestContext,
            paidTax: number[],
            listPrice = 1000,
            setup: {
                promotions?: Promotion[];
                deposit?: number;
                quote?: { price: number; quantity: number };
                surcharge?: boolean;
            } = {},
        ) {
            const testTax = config.taxOptions;
            const order = testOrder(
                ctx,
                paidTax.map(() => ({ listPrice, quantity: 3 })),
            );
            if (setup.surcharge) {
                order.surcharges = [fee(1)];
            }
            for (const line of order.lines) {
                if (setup.deposit != null) {
                    line.charges = [
                        {
                            adjustmentSource: 'deposit',
                            description: 'Deposit',
                            amount: 100,
                            amountWithTax: 100 + setup.deposit,
                        },
                    ];
                }
                if (setup.quote) {
                    // As setOrderLinePrices() stores a quote: the list price is its unit price.
                    line.listPrice = Math.round(setup.quote.price / setup.quote.quantity);
                    line.quotedLinePrice = setup.quote.price;
                    line.quotedQuantity = setup.quote.quantity;
                }
            }
            setTax(
                undefined,
                strategyTax(o => ({
                    lines: o.lines.map((l, i) => ({
                        orderLineId: l.id,
                        taxLines: vat(paidTax[i]),
                        ...(setup.deposit != null
                            ? {
                                  charges: [
                                      { adjustmentSource: 'deposit', taxLines: depositTax(setup.deposit) },
                                  ],
                              }
                            : {}),
                    })),
                    shippingLines: o.shippingLines.map(sl => ({ shippingLineId: sl.id, taxLines: vat(101) })),
                    surcharges: (o.surcharges ?? []).map(sc => ({ surchargeId: sc.id, taxLines: vat(41) })),
                })),
            );
            await runner.priceAndStore(ctx, order, { ...run(setup.promotions ?? []), reason: 'split' });
            config.taxOptions = testTax;
            order.orderPlacedAt = new Date();
            order.lines.forEach(line => (line.orderPlacedQuantity = line.quantity));
            return order;
        }

        /** Cancels units of the first line and stores the result, as cancelOrder does. */
        async function cancelUnits(ctx: RequestContext, order: Order, quantity: number) {
            const line = order.lines[0];
            const pricing = await runner.priceCancellation(ctx, order, {
                cancelled: [{ orderLineId: line.id, quantity }],
                cancelShipping: false,
            });
            if ('increase' in pricing) {
                throw new Error('Expected the cancellation to lower the order');
            }
            line.quantity -= quantity;
            storeOrderPriceSnapshot(order, order, pricing.snapshot);
            reload(order);
            return line.taxLines;
        }

        /** As the next request reads the order: a line's quote is its stored line price. */
        function reload(order: Order) {
            for (const line of order.lines) {
                line.quotedLinePrice = undefined;
                line.quotedQuantity = undefined;
                recordLoadedLinePrice(line);
            }
        }

        it('uses the amount for the line and the order totals', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(undefined, erp({ 1: 605 }).strategy);
            const { snapshot } = await runner.priceOrder(
                ctx,
                testOrder(ctx, [{ listPrice: 1000, quantity: 3 }]),
                run([]),
            );
            // The rate alone would give 600 on the line and 100 on shipping.
            expect(snapshot.lines[0].proratedLinePrice).toBe(3000);
            expect(snapshot.lines[0].proratedLinePriceWithTax).toBe(3605);
            expect(snapshot.subTotalWithTax).toBe(3605);
            expect(snapshot.shippingWithTax).toBe(601);
            expect(snapshot.totalWithTax).toBe(4206);
            expect(snapshot.taxSummary.reduce((total, t) => total + t.taxTotal, 0)).toBe(706);
        });

        it('keeps the gross of a gross line and moves its net', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: true });
            setTax(undefined, erp({ 1: 599 }).strategy);
            const { snapshot } = await runner.priceOrder(
                ctx,
                testOrder(ctx, [{ listPrice: 1200, quantity: 3 }]),
                run([]),
            );
            expect(snapshot.lines[0].proratedLinePriceWithTax).toBe(3600);
            expect(snapshot.lines[0].proratedLinePrice).toBe(3001);
        });

        const fee = (id: number) =>
            new Surcharge({
                id,
                description: 'Fee',
                sku: 'FEE',
                listPrice: 200,
                listPriceIncludesTax: false,
                taxLines: [{ description: 'VAT', taxRate: 20 }],
            });

        // A placed order keeps what was paid on its shipping lines and surcharges too.
        describe('the shipping lines and surcharges of a placed order', () => {
            const modification = (options: OrderPricingOptions = {}) => ({
                ...run([], options),
                changedLineIds: [2],
                reason: 'split' as const,
            });

            it('keeps the paid tax of an unchanged shipping line and surcharge', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                setTax(undefined, erp({ 1: 605, 2: 610 }, { shipping: 110, surcharge: 45 }).strategy);
                const order = await placedOrder(ctx, [605, 605], 1000, { surcharge: true });
                const { snapshot } = await runner.priceOrder(ctx, order, modification());
                expect(snapshot.shippingLines[0].taxLines).toEqual(vat(101));
                expect(snapshot.shippingLines[0].discountedPriceWithTax).toBe(601);
                expect(snapshot.surcharges[0].taxLines).toEqual(vat(41));
                expect(snapshot.surcharges[0].priceWithTax).toBe(241);
                // The changed line takes the new answer.
                expect(snapshot.lines[1].proratedLinePriceWithTax).toBe(3610);
            });

            it('gives them the new answer when asked to recalculate tax', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                setTax(undefined, erp({ 1: 605, 2: 610 }, { shipping: 110, surcharge: 45 }).strategy);
                const order = await placedOrder(ctx, [605, 605], 1000, { surcharge: true });
                const { snapshot } = await runner.priceOrder(
                    ctx,
                    order,
                    modification({ recalculateTax: true }),
                );
                expect(snapshot.shippingLines[0].taxLines).toEqual(vat(110));
                expect(snapshot.surcharges[0].taxLines).toEqual(vat(45));
            });

            it('gives a shipping line whose price changed the new answer', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                setTax(undefined, erp({ 1: 605, 2: 610 }, { shipping: 110, surcharge: 45 }).strategy);
                const order = await placedOrder(ctx, [605, 605], 1000, { surcharge: true });
                shippingQuote = { price: 550, taxRate: 20 };
                const { snapshot } = await runner.priceOrder(ctx, order, modification());
                expect(snapshot.shippingLines[0].taxLines).toEqual(vat(110));
                expect(snapshot.shippingLines[0].discountedPriceWithTax).toBe(660);
                expect(snapshot.surcharges[0].taxLines).toEqual(vat(41));
            });

            // The stored option isn't offered any more, so the calculator prices another one.
            it('gives a shipping line the new answer when the calculator prices another option', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                setTax(undefined, erp({ 1: 605, 2: 610 }, { shipping: 110, surcharge: 45 }).strategy);
                const order = await placedOrder(ctx, [605, 605]);
                order.shippingLines[0].shippingOptionCode = 'express';
                const { snapshot } = await runner.priceOrder(ctx, order, modification());
                expect(snapshot.shippingLines[0].taxLines).toEqual(vat(110));
            });

            it('gives a surcharge added in the run the new answer', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                setTax(undefined, erp({ 1: 605, 2: 610 }, { shipping: 110, surcharge: 45 }).strategy);
                const order = await placedOrder(ctx, [605, 605], 1000, { surcharge: true });
                // As OrderModifier adds it: not saved yet, with the tax of its list price.
                const added = fee(2);
                added.id = undefined as any;
                added.taxLines = [{ description: 'VAT', taxRate: 20, amount: 40 }];
                order.surcharges.push(added);
                const { snapshot } = await runner.priceOrder(ctx, order, modification());
                expect(snapshot.surcharges.map(sc => sc.taxLines)).toEqual([vat(41), vat(45)]);
            });

            it('gives the parts of a cart the new answer', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                setTax(undefined, erp({ 1: 605, 2: 610 }, { shipping: 110, surcharge: 45 }).strategy);
                const order = await placedOrder(ctx, [605, 605], 1000, { surcharge: true });
                order.orderPlacedAt = undefined;
                const { snapshot } = await runner.priceOrder(ctx, order, modification());
                expect(snapshot.shippingLines[0].taxLines).toEqual(vat(110));
                expect(snapshot.surcharges[0].taxLines).toEqual(vat(45));
            });

            describe('with the tax from the rates', () => {
                async function placedAtRates(ctx: RequestContext) {
                    const order = testOrder(ctx, [
                        { listPrice: 1000, quantity: 3 },
                        { listPrice: 1000, quantity: 3 },
                    ]);
                    await runner.priceAndStore(ctx, order, { ...run([]), reason: 'split' });
                    order.orderPlacedAt = new Date();
                    order.lines.forEach(line => (line.orderPlacedQuantity = line.quantity));
                    return order;
                }

                it('keeps the paid rate of an unchanged shipping line after a rate change', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = await placedAtRates(ctx);
                    shippingQuote = { price: 500, taxRate: 10 };
                    const { snapshot } = await runner.priceOrder(ctx, order, modification());
                    expect(snapshot.shippingLines[0].taxLines).toEqual([
                        expect.objectContaining({ taxRate: 20, amount: 100 }),
                    ]);
                    expect(snapshot.shippingLines[0].discountedPriceWithTax).toBe(600);
                });

                it('keeps the paid rate of a shipping line whose stored tax lines have no amounts', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = await placedAtRates(ctx);
                    // A tax line stored without its amount, as older data can be, although the type
                    // requires one
                    order.shippingLines[0].taxLines = [
                        { description: 'shipping tax', taxRate: 20 },
                    ] as unknown as ShippingLine['taxLines'];
                    shippingQuote = { price: 500, taxRate: 10 };
                    const { snapshot } = await runner.priceOrder(ctx, order, modification());
                    expect(snapshot.shippingLines[0].taxLines).toEqual([
                        expect.objectContaining({ taxRate: 20, amount: 100 }),
                    ]);
                });

                // OrderModifier clears the tax lines of a shipping line moved to another method or option.
                it('takes the new rate for a shipping line without tax lines', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = await placedAtRates(ctx);
                    order.shippingLines[0].taxLines = [];
                    shippingQuote = { price: 500, taxRate: 10 };
                    const { snapshot } = await runner.priceOrder(ctx, order, modification());
                    expect(snapshot.shippingLines[0].taxLines).toEqual([
                        expect.objectContaining({ taxRate: 10, amount: 50 }),
                    ]);
                });

                it('takes the new rate when asked to recalculate tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = await placedAtRates(ctx);
                    shippingQuote = { price: 500, taxRate: 10 };
                    const { snapshot } = await runner.priceOrder(
                        ctx,
                        order,
                        modification({ recalculateTax: true }),
                    );
                    expect(snapshot.shippingLines[0].taxLines).toEqual([
                        expect.objectContaining({ taxRate: 10, amount: 50 }),
                    ]);
                });

                it('takes the new rate when the calculator prices another option', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = await placedAtRates(ctx);
                    order.shippingLines[0].shippingOptionCode = 'express';
                    shippingQuote = { price: 500, taxRate: 10 };
                    const { snapshot } = await runner.priceOrder(ctx, order, modification());
                    expect(snapshot.shippingLines[0].taxLines).toEqual([
                        expect.objectContaining({ taxRate: 10, amount: 50 }),
                    ]);
                });
            });
        });

        it('uses amounts for shipping lines and surcharges, asking once per calculation', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const { strategy, calls } = erp({ 1: 605 });
            setTax(undefined, strategy);
            const order = testOrder(ctx, [{ listPrice: 1000, quantity: 3 }]);
            order.surcharges = [fee(1)];
            const { snapshot } = await runner.priceOrder(ctx, order, run([]));
            expect(snapshot.shippingLines[0].discountedPriceWithTax).toBe(601);
            expect(snapshot.surcharges[0].priceWithTax).toBe(241);
            expect(calls).toEqual([1]);
        });

        it('keeps the paid amount of an unchanged line on a placed order', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(undefined, erp({ 1: 610, 2: 610 }).strategy);
            const order = await placedOrder(ctx, [605, 605]);
            const { snapshot } = await runner.priceOrder(ctx, order, {
                ...run([]),
                changedLineIds: [2],
                reason: 'split' as const,
            });
            expect(snapshot.lines[0].taxLines).toEqual(vat(605));
            expect(snapshot.lines[0].proratedLinePriceWithTax).toBe(3605);
            // The changed line takes the new answer.
            expect(snapshot.lines[1].proratedLinePriceWithTax).toBe(3610);
        });

        // OSS-1822: a cancellation stores the remaining units' share of the paid tax on the line.
        it('keeps the paid amount of a placed line with fewer units than were placed', async () => {
            for (const pricesIncludeTax of [false, true]) {
                const ctx = createRequestContext({ pricesIncludeTax });
                setTax(undefined, erp({ 1: 402 }).strategy);
                const order = await placedOrder(ctx, [605], pricesIncludeTax ? 1200 : 1000);
                const remaining = await cancelUnits(ctx, order, 1);
                expect(remaining).toEqual(vat(403));
                const { snapshot } = await runner.priceOrder(ctx, order, { ...run([]), reason: 'split' });
                expect(snapshot.lines[0].taxLines).toEqual(vat(403));
                expect(snapshot.lines[0].proratedLinePriceWithTax - snapshot.lines[0].proratedLinePrice).toBe(
                    403,
                );
            }
        });

        // A line that a modification added has orderPlacedQuantity 0, and a line that it raised keeps
        // the quantity it was placed with.
        it('keeps the paid amount of a placed line with more units than were placed', async () => {
            for (const pricesIncludeTax of [false, true]) {
                for (const orderPlacedQuantity of [0, 2]) {
                    const ctx = createRequestContext({ pricesIncludeTax });
                    setTax(undefined, erp({ 1: 610 }).strategy);
                    const order = await placedOrder(ctx, [605], pricesIncludeTax ? 1200 : 1000);
                    order.lines[0].orderPlacedQuantity = orderPlacedQuantity;
                    const { snapshot } = await runner.priceOrder(ctx, order, {
                        ...run([]),
                        reason: 'split',
                    });
                    expect(snapshot.lines[0].taxLines).toEqual(vat(605));
                    expect(
                        snapshot.lines[0].proratedLinePriceWithTax - snapshot.lines[0].proratedLinePrice,
                    ).toBe(605);
                }
            }
        });

        // OSS-1822: changedLineIds may leave a line out, so the stored value decides.
        it('asks again about a placed line whose quantity changed without being listed as changed', async () => {
            for (const pricesIncludeTax of [false, true]) {
                const ctx = createRequestContext({ pricesIncludeTax });
                setTax(undefined, erp({ 1: 402 }).strategy);
                const order = await placedOrder(ctx, [605], pricesIncludeTax ? 1200 : 1000);
                order.lines[0].quantity = 2;
                const { snapshot } = await runner.priceOrder(ctx, order, { ...run([]), reason: 'split' });
                expect(snapshot.lines[0].taxLines).toEqual(vat(402));
            }
        });

        it('asks again about a placed line that was never stored', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(undefined, erp({ 1: 610 }).strategy);
            const order = await placedOrder(ctx, [605]);
            order.lines[0].proratedLinePrice = undefined as unknown as number;
            const { snapshot } = await runner.priceOrder(ctx, order, { ...run([]), reason: 'split' });
            expect(snapshot.lines[0].taxLines).toEqual(vat(610));
        });

        // OSS-1822: a cancellation stores 0 for a line with no units left.
        it('keeps 0 for a placed line that was cancelled to no units', async () => {
            for (const pricesIncludeTax of [false, true]) {
                const ctx = createRequestContext({ pricesIncludeTax });
                setTax(undefined, erp({ 1: 9 }).strategy);
                const order = await placedOrder(ctx, [605], pricesIncludeTax ? 1200 : 1000);
                expect(await cancelUnits(ctx, order, 3)).toEqual(vat(0));
                const { snapshot } = await runner.priceOrder(ctx, order, { ...run([]), reason: 'split' });
                expect(snapshot.lines[0].taxLines).toEqual(vat(0));
                expect(snapshot.lines[0].proratedLinePriceWithTax).toBe(0);
            }
        });

        // A line with no units left whose stored values are still those of its former units
        it('gives a placed line with no units left the new answer', async () => {
            for (const pricesIncludeTax of [false, true]) {
                const ctx = createRequestContext({ pricesIncludeTax });
                setTax(undefined, erp({ 1: 0 }).strategy);
                const order = await placedOrder(ctx, [405], pricesIncludeTax ? 1200 : 1000);
                order.lines[0].quantity = 0;
                order.lines[0].orderPlacedQuantity = 0;
                const { snapshot } = await runner.priceOrder(ctx, order, { ...run([]), reason: 'split' });
                expect(snapshot.lines[0].taxLines).toEqual(vat(0));
                expect(snapshot.lines[0].proratedLinePriceWithTax).toBe(0);
            }
        });

        describe('a placed line under an order promotion', () => {
            function fixedOrderPromotion(amount: number) {
                const action = new PromotionOrderAction({
                    code: 'order_fixed',
                    description: [{ languageCode: LanguageCode.en, value: '' }],
                    args: {},
                    execute: () => -amount,
                });
                return new Promotion({
                    id: 3,
                    name: `${amount} off`,
                    conditions: [{ code: always.code, args: [] }],
                    promotionConditions: [always],
                    actions: [{ code: action.code, args: [] }],
                    promotionActions: [action],
                });
            }

            /** A placed order of two lines, paid with 605 each, with the promotion's shares stored. */
            async function placedWithShares(ctx: RequestContext, listPrice: number) {
                setTax(undefined, erp({ 1: 610, 2: 610 }).strategy);
                return placedOrder(ctx, [605, 605], listPrice, { promotions: [fixedOrderPromotion(300)] });
            }

            it('keeps the paid tax when the promotion gives the line the same share', async () => {
                for (const pricesIncludeTax of [false, true]) {
                    const ctx = createRequestContext({ pricesIncludeTax });
                    const order = await placedWithShares(ctx, pricesIncludeTax ? 1200 : 1000);
                    const { snapshot } = await runner.priceOrder(ctx, order, {
                        ...run([fixedOrderPromotion(300)]),
                        reason: 'split',
                    });
                    expect(snapshot.lines[0].taxLines).toEqual(vat(605));
                }
            });

            // A stored adjustment is the step in the line total in the stored basis, which can differ
            // from the amount that the promotion gives when it is tested again.
            it('keeps the paid tax of a stored line when the promotion is tested again', async () => {
                for (const pricesIncludeTax of [false, true]) {
                    const ctx = createRequestContext({ pricesIncludeTax });
                    setTax(undefined, erp({ 1: 605, 2: 605 }).strategy);
                    const order = await placedOrder(ctx, [605, 605], pricesIncludeTax ? 1201 : 1001);
                    // 7% of 6006 is 420.42, so the shares are not whole amounts.
                    await runner.priceAndStore(ctx, order, {
                        ...run([orderPromotion(7)]),
                        reason: 'split',
                    });
                    expect(order.lines[0].taxLines).toEqual(vat(605));
                    setTax(undefined, erp({ 1: 610, 2: 610 }).strategy);
                    const { snapshot } = await runner.priceOrder(
                        createRequestContext({ pricesIncludeTax }),
                        order,
                        { ...run([orderPromotion(7)]), reason: 'split' },
                    );
                    expect(snapshot.lines[0].taxLines).toEqual(vat(605));
                }
            });

            it('asks again about an unchanged line whose share of the promotion moved', async () => {
                for (const pricesIncludeTax of [false, true]) {
                    const ctx = createRequestContext({ pricesIncludeTax });
                    const order = await placedWithShares(ctx, pricesIncludeTax ? 1200 : 1000);
                    order.lines[1].quantity = 4;
                    const { snapshot } = await runner.priceOrder(ctx, order, {
                        ...run([fixedOrderPromotion(300)]),
                        changedLineIds: [2],
                        reason: 'split',
                    });
                    expect(snapshot.lines[0].taxLines).toEqual(vat(610));
                }
            });
        });

        it('keeps the paid tax of a charge with the paid tax of its line', async () => {
            for (const pricesIncludeTax of [false, true]) {
                const ctx = createRequestContext({ pricesIncludeTax });
                setTax(
                    undefined,
                    strategyTax(o => ({
                        lines: o.lines.map(l => ({
                            orderLineId: l.id,
                            taxLines: vat(610),
                            charges: [{ adjustmentSource: 'deposit', taxLines: depositTax(9) }],
                        })),
                        shippingLines: o.shippingLines.map(sl => ({
                            shippingLineId: sl.id,
                            taxLines: vat(101),
                        })),
                        surcharges: [],
                    })),
                );
                const order = await placedOrder(ctx, [605], pricesIncludeTax ? 1200 : 1000, { deposit: 7 });
                expect(order.lines[0].charges[0].taxLines).toEqual(depositTax(7));
                const { snapshot } = await runner.priceOrder(ctx, order, { ...run([]), reason: 'split' });
                expect(snapshot.lines[0].taxLines).toEqual(vat(605));
                expect(snapshot.lines[0].charges[0].taxLines).toEqual(depositTax(7));
                expect(snapshot.lines[0].charges[0].amountWithTax - snapshot.lines[0].charges[0].amount).toBe(
                    7,
                );
            }
        });

        // OSS-1839: each cancellation stores the line price of the units left, scaled from the last
        // stored value: 100 for 3 units comes to 67 for 2, then 34 for the last unit. The next
        // request prices the line from that stored price, so its value doesn't move and it keeps
        // the tax it was paid with. A quote scaled from the first stored price would give 33.
        it('keeps the paid tax of a quoted line cancelled in two steps', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(undefined, erp({ 1: 99 }).strategy);
            const order = await placedOrder(ctx, [20], 1000, { quote: { price: 100, quantity: 3 } });
            await cancelUnits(ctx, order, 1);
            expect(order.lines[0].proratedLinePrice).toBe(67);
            const paid = await cancelUnits(ctx, order, 1);
            expect(order.lines[0].proratedLinePrice).toBe(34);
            const { snapshot } = await runner.priceOrder(ctx, order, { ...run([]), reason: 'split' });
            expect(paid).toEqual(vat(6));
            expect(snapshot.lines[0].proratedLinePrice).toBe(34);
            expect(snapshot.lines[0].taxLines).toEqual(paid);
        });

        // OSS-1839: a stored line price is a quote for the quantity it was stored at only. A new
        // quantity that nothing quotes again is priced at the stored unit price, which is the list
        // price, times the new quantity.
        it('prices a stored quoted line at its stored unit price once its quantity changes', async () => {
            for (const [quote, unitPrice] of [
                [100, 33],
                [1000, 333],
            ]) {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = await placedOrder(ctx, [20], 1000, { quote: { price: quote, quantity: 3 } });
                reload(order);
                const line = order.lines[0];
                expect([line.linePrice, line.unitPrice, line.listPrice]).toEqual([
                    quote,
                    unitPrice,
                    unitPrice,
                ]);
                const same = await runner.priceOrder(ctx, order, { ...run([]), reason: 'split' });
                expect(same.snapshot.lines[0].linePrice).toBe(quote);
                line.quantity = 4;
                const changed = await runner.priceOrder(ctx, order, { ...run([]), reason: 'split' });
                expect(changed.snapshot.lines[0].linePrice).toBe(unitPrice * 4);
                expect(changed.snapshot.lines[0].unitPrice).toBe(unitPrice);
            }
        });

        describe('line prices by reason', () => {
            /**
             * Runs `body` with an OrderItemPriceCalculationStrategy that prices every unit at 1000
             * and records the quantities it is given, and a ChangedPriceHandlingStrategy that
             * records its calls.
             */
            async function withLinePricing(
                body: (calls: { unit: number[]; changedPrice: number }) => Promise<void>,
            ) {
                const strategy = config.orderOptions.orderPricingStrategy as any;
                const previousVariants = strategy.productVariantService;
                const previousLinePrices = config.orderOptions.orderItemPriceCalculationStrategy;
                const previousChangedPrice = config.orderOptions.changedPriceHandlingStrategy;
                const calls = { unit: [] as number[], changedPrice: 0 };
                strategy.productVariantService = { applyStorePriceAndTax: (v: any) => v };
                config.orderOptions.orderItemPriceCalculationStrategy = {
                    calculateUnitPrice: (c, variant, fields, o, quantity) => {
                        calls.unit.push(quantity);
                        return { price: 1000, priceIncludesTax: false };
                    },
                };
                config.orderOptions.changedPriceHandlingStrategy = {
                    handlePriceChange: (c, price) => {
                        calls.changedPrice++;
                        return price;
                    },
                };
                try {
                    await body(calls);
                } finally {
                    strategy.productVariantService = previousVariants;
                    config.orderOptions.orderItemPriceCalculationStrategy = previousLinePrices;
                    config.orderOptions.changedPriceHandlingStrategy = previousChangedPrice;
                }
            }

            it('a split run keeps the list prices of a seller order', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = testOrder(ctx, [{ listPrice: 700 }, { listPrice: 800 }]);
                await withLinePricing(async calls => {
                    const { snapshot } = await runner.priceOrder(ctx, order, {
                        ...run([]),
                        changedLineIds: [1, 2],
                        reason: 'split',
                    });
                    expect(calls.unit).toEqual([]);
                    expect(snapshot.lines.map(l => l.linePrice)).toEqual([700, 800]);
                });
            });

            it('a modification prices only its changed lines, without changed-price handling', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = testOrder(ctx, [{ listPrice: 700 }, { listPrice: 800, quantity: 2 }]);
                order.orderPlacedAt = new Date('2026-01-01T00:00:00Z');
                order.lines.forEach(line => {
                    line.orderPlacedQuantity = line.quantity;
                    line.initialListPrice = line.listPrice;
                });
                await withLinePricing(async calls => {
                    const { snapshot } = await runner.priceOrder(ctx, order, {
                        ...run([]),
                        changedLineIds: [2],
                        reason: 'modification',
                    });
                    expect(calls.unit).toEqual([2]);
                    expect(calls.changedPrice).toBe(0);
                    expect(snapshot.lines.map(l => l.linePrice)).toEqual([700, 2000]);
                });
            });

            it('a modification takes line prices only for its changed lines', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = testOrder(ctx, [{ listPrice: 700 }, { listPrice: 800 }]);
                order.orderPlacedAt = new Date('2026-01-01T00:00:00Z');
                order.lines.forEach(line => (line.orderPlacedQuantity = line.quantity));
                await withLinePricing(async () => {
                    const { snapshot } = await runner.priceOrder(
                        ctx,
                        order,
                        {
                            ...run([]),
                            changedLineIds: [2],
                            reason: 'modification',
                        },
                        erpLayer(
                            order.lines.map(l => ({
                                orderLineId: l.id,
                                price: 900,
                                priceIncludesTax: false,
                            })),
                        ),
                    );
                    expect(snapshot.lines.map(l => l.linePrice)).toEqual([700, 900]);
                });
            });

            describe('the discounts and charges of a line price', () => {
                const linePrice = (orderLineId: ID, amount: number): ExternalLinePrice => ({
                    orderLineId,
                    price: 900,
                    priceIncludesTax: false,
                    adjustments: [
                        {
                            adjustmentSource: 'erp:ZGRP',
                            type: AdjustmentType.PROMOTION,
                            description: 'Group scale',
                            amount: -amount,
                        },
                    ],
                    charges: [{ adjustmentSource: 'erp:HM00', description: 'Freight', amount }],
                });
                const partsOf = (order: Order) =>
                    order.lines.map(line => [
                        ...line.adjustments.map(a => `${a.adjustmentSource} ${a.amount}`),
                        ...(line.charges ?? []).map(c => `${c.adjustmentSource} ${c.amount}`),
                    ]);

                /** A placed order of two lines, priced from line prices with parts of 10 each. */
                async function placedWithLinePrices(ctx: RequestContext) {
                    const order = testOrder(ctx, [{ listPrice: 1000 }, { listPrice: 1000 }]);
                    await runner.priceAndStore(
                        ctx,
                        order,
                        {
                            ...run([]),
                        },
                        erpLayer(order.lines.map(line => linePrice(line.id, 10))),
                    );
                    order.orderPlacedAt = new Date('2026-01-01T00:00:00Z');
                    for (const line of order.lines) {
                        line.orderPlacedQuantity = line.quantity;
                        line.initialListPrice = line.listPrice;
                        // As loaded from the database
                        line.quotedLinePrice = undefined;
                        line.quotedQuantity = undefined;
                        recordLoadedLinePrice(line);
                    }
                    return order;
                }

                it("stores the parts as the line's own", async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    await withLinePricing(async () => {
                        const order = await placedWithLinePrices(ctx);
                        expect(partsOf(order)).toEqual([
                            ['erp:ZGRP -10', 'erp:HM00 10'],
                            ['erp:ZGRP -10', 'erp:HM00 10'],
                        ]);
                        expect(order.lines[0].charges?.[0]).toMatchObject({ keep: true });
                        expect(order.lines[0].charges?.[0].source).toBeUndefined();
                        expect(order.lines[0].adjustments[0]).toMatchObject({ keep: true });
                        expect(
                            (order.lines[0].adjustments[0] as { source?: unknown }).source,
                        ).toBeUndefined();
                    });
                });

                it('an untouched line keeps them through a modification, and a new line price replaces them', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    await withLinePricing(async () => {
                        const order = await placedWithLinePrices(ctx);
                        await runner.priceAndStore(
                            ctx,
                            order,
                            {
                                ...run([]),
                                changedLineIds: [2],
                                reason: 'modification',
                            },
                            erpLayer(order.lines.map(line => linePrice(line.id, 20))),
                        );
                        expect(partsOf(order)).toEqual([
                            ['erp:ZGRP -10', 'erp:HM00 10'],
                            ['erp:ZGRP -20', 'erp:HM00 20'],
                        ]);
                    });
                });

                it('a modification without line prices keeps them on the lines it does not change', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    await withLinePricing(async () => {
                        const order = await placedWithLinePrices(ctx);
                        await runner.priceAndStore(ctx, order, {
                            ...run([]),
                            changedLineIds: [2],
                            reason: 'modification',
                        });
                        expect(partsOf(order)[0]).toEqual(['erp:ZGRP -10', 'erp:HM00 10']);
                    });
                });

                it('a placed order keeps them when it is priced again without a changed line', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    await withLinePricing(async () => {
                        const order = await placedWithLinePrices(ctx);
                        for (const linePrices of [
                            undefined,
                            order.lines.map(line => linePrice(line.id, 20)),
                        ]) {
                            await runner.priceAndStore(
                                ctx,
                                order,
                                {
                                    ...run([]),
                                    reason: 'recalculation',
                                },
                                erpLayer(linePrices),
                            );
                            expect(partsOf(order)).toEqual([
                                ['erp:ZGRP -10', 'erp:HM00 10'],
                                ['erp:ZGRP -10', 'erp:HM00 10'],
                            ]);
                        }
                    });
                });

                it('a split keeps them', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    await withLinePricing(async () => {
                        const order = await placedWithLinePrices(ctx);
                        await runner.priceAndStore(ctx, order, { ...run([]), reason: 'split' });
                        expect(partsOf(order)).toEqual([
                            ['erp:ZGRP -10', 'erp:HM00 10'],
                            ['erp:ZGRP -10', 'erp:HM00 10'],
                        ]);
                    });
                });

                it('a cart replaces them on every run with line prices', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    await withLinePricing(async () => {
                        const order = testOrder(ctx, [{ listPrice: 1000 }, { listPrice: 1000 }]);
                        await runner.priceAndStore(
                            ctx,
                            order,
                            {
                                ...run([]),
                            },
                            erpLayer(order.lines.map(line => linePrice(line.id, 10))),
                        );
                        await runner.priceAndStore(
                            ctx,
                            order,
                            {
                                ...run([]),
                            },
                            erpLayer([linePrice(1, 20)]),
                        );
                        expect(partsOf(order)).toEqual([['erp:ZGRP -20', 'erp:HM00 20'], []]);
                    });
                });

                // A layer that couldn't reach the external system passes no line prices
                it('a run without line prices removes them from a line it prices again, and only them', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    await withLinePricing(async () => {
                        const order = testOrder(ctx, [{ listPrice: 1000 }, { listPrice: 1000 }]);
                        await runner.priceAndStore(
                            ctx,
                            order,
                            run([]),
                            erpLayer(order.lines.map(line => linePrice(line.id, 10))),
                        );
                        // A charge of the line's own, which a plugin stored
                        order.lines[0].charges = [
                            ...(order.lines[0].charges ?? []),
                            {
                                adjustmentSource: 'gift-wrap',
                                description: 'Gift wrap',
                                amount: 100,
                                amountWithTax: 100,
                            },
                        ];
                        await runner.priceAndStore(ctx, order, { ...run([]), changedLineIds: [1] });
                        expect(partsOf(order)).toEqual([['gift-wrap 100'], ['erp:ZGRP -10', 'erp:HM00 10']]);
                        expect(order.lines.map(line => line.linePrice)).toEqual([1000, 900]);
                    });
                });
            });
        });

        // OSS-1825 review: a draft order isn't active, and a change to it requotes every line too
        it('quotes every line of a draft order when the order changes', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = testOrder(ctx, [{ listPrice: 1000 }, { listPrice: 1000 }]);
            order.active = false;
            const strategy = config.orderOptions.orderPricingStrategy as any;
            const previousVariants = strategy.productVariantService;
            const previousLinePrices = config.orderOptions.orderItemPriceCalculationStrategy;
            strategy.productVariantService = { applyStorePriceAndTax: (v: any) => v };
            config.orderOptions.orderItemPriceCalculationStrategy = {
                calculateUnitPrice: () => ({ price: 1000, priceIncludesTax: false }),
            };
            try {
                const { snapshot } = await runner.priceOrder(
                    ctx,
                    order,
                    {
                        ...run([]),
                    },
                    erpLayer(
                        order.lines.map(l => ({ orderLineId: l.id, price: 900, priceIncludesTax: false })),
                    ),
                );
                expect(snapshot.lines.map(l => l.proratedLinePrice)).toEqual([900, 900]);
            } finally {
                strategy.productVariantService = previousVariants;
                config.orderOptions.orderItemPriceCalculationStrategy = previousLinePrices;
            }
        });

        // OSS-1825 review: a requote of every line must not lose the paid tax of an unchanged
        // line's charge, and a changed charge takes the new answer.
        describe('a requote of a placed order with a deposit', () => {
            // A new answer for the deposit's tax is its rate plus 2 cents; the paid tax is 7.
            type Charge = NonNullable<ExternalLinePrice['charges']>[number];
            const cases: Array<[string, Partial<Charge>, number, number]> = [
                ['unchanged', {}, 7, 7],
                ['renamed', { description: 'Pfand' }, 7, 7],
                ['at another rate', { taxLines: [{ description: 'Deposit VAT', taxRate: 19 }] }, 19, 21],
            ];
            for (const [name, change, rate, unchangedTax] of cases) {
                it(`gives the deposit of the unchanged line ${unchangedTax === 7 ? 'its paid' : 'the new'} tax when it is ${name}`, async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = await placedOrder(ctx, [605, 605], 1000, { deposit: 7 });
                    const strategy = config.orderOptions.orderPricingStrategy as any;
                    const previousVariants = strategy.productVariantService;
                    const previousLinePrices = config.orderOptions.orderItemPriceCalculationStrategy;
                    strategy.productVariantService = { applyStorePriceAndTax: (v: any) => v };
                    config.orderOptions.orderItemPriceCalculationStrategy = {
                        calculateUnitPrice: () => ({ price: 1000, priceIncludesTax: false }),
                    };
                    const linePrices = order.lines.map(l => ({
                        orderLineId: l.id,
                        price: 3000,
                        priceIncludesTax: false,
                        charges: [
                            {
                                adjustmentSource: 'deposit',
                                description: 'Deposit',
                                amount: 100,
                                taxLines: [{ description: 'Deposit VAT', taxRate: 7 }],
                                ...change,
                            },
                        ],
                    }));
                    setTax(
                        undefined,
                        strategyTax(o => ({
                            lines: o.lines.map(l => ({
                                orderLineId: l.id,
                                taxLines: vat(610),
                                charges: [
                                    {
                                        adjustmentSource: 'deposit',
                                        taxLines: [
                                            { description: 'Deposit VAT', taxRate: rate, amount: rate + 2 },
                                        ],
                                    },
                                ],
                            })),
                            shippingLines: o.shippingLines.map(sl => ({
                                shippingLineId: sl.id,
                                taxLines: vat(101),
                            })),
                            surcharges: [],
                        })),
                    );
                    try {
                        const { snapshot } = await runner.priceOrder(
                            ctx,
                            order,
                            {
                                ...run([]),
                                changedLineIds: [order.lines[1].id],
                            },
                            erpLayer(linePrices),
                        );
                        const [unchanged, changed] = snapshot.lines;
                        expect(unchanged.charges[0].taxLines?.map(t => [t.taxRate, t.amount])).toEqual([
                            [rate, unchangedTax],
                        ]);
                        expect(unchanged.charges[0].amountWithTax - unchanged.charges[0].amount).toBe(
                            unchangedTax,
                        );
                        expect(changed.charges[0].taxLines?.map(t => [t.taxRate, t.amount])).toEqual([
                            [rate, rate + 2],
                        ]);
                    } finally {
                        strategy.productVariantService = previousVariants;
                        config.orderOptions.orderItemPriceCalculationStrategy = previousLinePrices;
                    }
                });
            }
        });

        // OSS-1821: a modification that lowers the line passes it as a kept line, which keeps the
        // values its cancellation stored
        it('keeps a quoted line that a modification lowered as its cancellation stored it', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(undefined, erp({ 1: 99 }).strategy);
            const order = await placedOrder(ctx, [20], 1000, { quote: { price: 100, quantity: 3 } });
            await cancelUnits(ctx, order, 1);
            const paid = await cancelUnits(ctx, order, 1);
            const kept = readStoredPriceResult(order).lines[0];
            const { snapshot } = await runner.priceOrder(ctx, order, {
                ...run([]),
                reason: 'split',
                keptLines: [kept],
            });
            expect(snapshot.lines[0].proratedLinePrice).toBe(34);
            expect(snapshot.lines[0].taxLines).toEqual(paid);
        });

        // OSS-1821
        it('prices a kept line again when asked to recalculate tax', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(undefined, erp({ 1: 99 }).strategy);
            const order = await placedOrder(ctx, [20], 1000, { quote: { price: 100, quantity: 3 } });
            await cancelUnits(ctx, order, 1);
            await cancelUnits(ctx, order, 1);
            const kept = readStoredPriceResult(order).lines[0];
            const { snapshot } = await runner.priceOrder(ctx, order, {
                ...run([], { recalculateTax: true }),
                reason: 'split',
                keptLines: [kept],
            });
            expect(snapshot.lines[0].proratedLinePrice).toBe(34);
            expect(snapshot.lines[0].taxLines).toEqual(vat(99));
        });

        // OSS-1821
        it('prices a kept line again when the promotions change its adjustments', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(undefined, erp({ 1: 605 }).strategy);
            const order = await placedOrder(ctx, [605]);
            await cancelUnits(ctx, order, 1);
            const kept = readStoredPriceResult(order).lines[0];
            const { snapshot } = await runner.priceOrder(ctx, order, {
                ...run([itemPromotion(10)]),
                reason: 'split',
                keptLines: [kept],
            });
            expect(snapshot.lines[0].adjustments.map(a => a.amount)).toEqual([-200]);
            expect(snapshot.lines[0].proratedLinePrice).toBe(1800);
        });

        it('keeps the paid tax of a line and its charge after a partial cancellation', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(
                undefined,
                strategyTax(o => ({
                    lines: o.lines.map(l => ({
                        orderLineId: l.id,
                        taxLines: vat(610),
                        charges: [{ adjustmentSource: 'deposit', taxLines: depositTax(9) }],
                    })),
                    shippingLines: o.shippingLines.map(sl => ({ shippingLineId: sl.id, taxLines: vat(101) })),
                    surcharges: [],
                })),
            );
            const order = await placedOrder(ctx, [605], 1000, { deposit: 7 });
            const paid = await cancelUnits(ctx, order, 1);
            expect(order.lines[0].proratedLinePrice).toBe(2067);
            const paidDeposit = order.lines[0].charges[0].taxLines;
            const { snapshot } = await runner.priceOrder(ctx, order, { ...run([]), reason: 'split' });
            expect(snapshot.lines[0].taxLines).toEqual(paid);
            expect(snapshot.lines[0].charges[0].taxLines).toEqual(paidDeposit);
            expect(snapshot.lines[0].proratedLinePrice).toBe(2067);
        });

        it('replaces the amounts of a placed order when asked to recalculate tax', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(undefined, erp({ 1: 610 }).strategy);
            const order = await placedOrder(ctx, [605]);
            const { snapshot } = await runner.priceOrder(ctx, order, run([], { recalculateTax: true }));
            expect(snapshot.lines[0].proratedLinePriceWithTax).toBe(3610);
        });

        // In a cart the ERP may move a rounding difference from one line to another.
        it('gives an unchanged cart line the new answer', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(undefined, erp({ 1: 610 }).strategy);
            const order = testOrder(ctx, [{ listPrice: 1000, quantity: 3 }]);
            order.lines[0].taxLines = vat(605);
            const { snapshot } = await runner.priceOrder(ctx, order, run([]));
            expect(snapshot.lines[0].proratedLinePriceWithTax).toBe(3610);
        });

        it('judges a promotion on the rate, so it does not turn on and off', async () => {
            const atLeast3600 = new PromotionCondition({
                args: {},
                code: 'at_least_3600',
                description: [{ languageCode: LanguageCode.en, value: '' }],
                check: (ctx, o) => o.subTotalWithTax >= 3600,
            });
            for (const pricesIncludeTax of [false, true]) {
                const ctx = createRequestContext({ pricesIncludeTax });
                // The ERP's tax is one cent below the rate's on the undiscounted line.
                setTax(
                    undefined,
                    strategyTax(o => ({
                        lines: o.lines.map(l => ({ orderLineId: l.id, taxLines: vat(539) })),
                        shippingLines: o.shippingLines.map(sl => ({
                            shippingLineId: sl.id,
                            taxLines: vat(100),
                        })),
                        surcharges: [],
                    })),
                );
                const listPrice = pricesIncludeTax ? 1200 : 1000;
                const first = await runner.priceOrder(
                    ctx,
                    testOrder(ctx, [{ listPrice, quantity: 3 }]),
                    run([orderPromotion(10, atLeast3600)]),
                );
                expect(first.snapshot.promotions.length).toBe(1);
                // Priced again with the stored tax lines, the promotion still applies.
                const again = testOrder(ctx, [{ listPrice, quantity: 3 }]);
                again.lines[0].taxLines = first.snapshot.lines[0].taxLines;
                const second = await runner.priceOrder(ctx, again, run([orderPromotion(10, atLeast3600)]));
                expect(second.snapshot.promotions.length).toBe(1);
                expect(second.snapshot.totalWithTax).toBe(first.snapshot.totalWithTax);
            }
        });
    });

    // A 3.9 strategy set its tax amounts from calculate(); v4 ignores them
    describe('tax amounts from calculate()', () => {
        class AmountsFromCalculate extends DefaultTaxLineCalculationStrategy {
            calculate(args: Parameters<DefaultTaxLineCalculationStrategy['calculate']>[0]) {
                return super.calculate(args).map(t => ({ ...t, amount: 605 }));
            }
        }

        afterEach(() => {
            vi.restoreAllMocks();
        });

        it('ignores them and warns once per strategy that it should use calculateOrderTaxLines', async () => {
            const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(undefined, new AmountsFromCalculate());
            for (let i = 0; i < 2; i++) {
                const { snapshot } = await runner.priceOrder(
                    ctx,
                    testOrder(ctx, [{ listPrice: 1000, quantity: 3 }]),
                    run([]),
                );
                expect(snapshot.lines[0].taxLines.map(t => t.amount)).toEqual([600]);
            }
            const warnings = warn.mock.calls.filter(([message]) => /calculateOrderTaxLines/.test(message));
            expect(warnings.length).toBe(1);
            expect(warnings[0][0]).toMatch(/^AmountsFromCalculate\.calculate\(\) returns tax amounts/);
        });

        it('does not warn when the strategy implements calculateOrderTaxLines', async () => {
            const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const strategy = new AmountsFromCalculate();
            (strategy as any).calculateOrderTaxLines = (c: RequestContext, o: Order) =>
                Promise.resolve({
                    lines: o.lines.map(l => ({ orderLineId: l.id, taxLines: vat(605) })),
                    shippingLines: o.shippingLines.map(sl => ({ shippingLineId: sl.id, taxLines: vat(100) })),
                    surcharges: [],
                });
            setTax(undefined, strategy);
            await runner.priceOrder(ctx, testOrder(ctx, [{ listPrice: 1000, quantity: 3 }]), run([]));
            expect(warn.mock.calls.some(([message]) => /calculateOrderTaxLines/.test(message))).toBe(false);
        });
    });

    describe('tax of a charge from calculateOrderTaxLines', () => {
        const deposit = {
            adjustmentSource: 'deposit',
            description: 'Deposit',
            amount: 100,
            amountWithTax: 100,
        };
        const depositTax = [{ description: 'Deposit VAT', taxRate: 7, amount: 7 }];

        function orderWithDeposit(ctx: RequestContext) {
            const order = testOrder(ctx, [{ listPrice: 1000 }]);
            order.lines[0].charges = [{ ...deposit }];
            return order;
        }

        it('gives a charge with its own tax lines their tax, apart from the line tax', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(
                undefined,
                strategyTax(o => ({
                    lines: o.lines.map(l => ({
                        orderLineId: l.id,
                        taxLines: vat(200),
                        charges: [{ adjustmentSource: 'deposit', taxLines: depositTax }],
                    })),
                    shippingLines: o.shippingLines.map(s => ({ shippingLineId: s.id, taxLines: vat(100) })),
                    surcharges: [],
                })),
            );
            const { result } = await runner.priceOrder(ctx, orderWithDeposit(ctx), run([]));
            const [line] = result.lines;
            expect(line.linePrice).toBe(1000);
            expect(line.linePriceWithTax).toBe(1200);
            expect(line.charges).toEqual([{ ...deposit, amountWithTax: 107, taxLines: depositTax }]);
            expect(line.taxLines).toEqual(vat(200));
            // OSS-1825: the prorated unit prices include the charge, as the prorated line price does.
            expect(line.unitPriceWithTax).toBe(1200);
            expect(line.proratedUnitPrice).toBe(1100);
            expect(line.proratedUnitPriceWithTax).toBe(1307);
        });

        // OSS-1825
        it('prices a charge from the rates, taxed like its line', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const { result, snapshot } = await runner.priceOrder(ctx, orderWithDeposit(ctx), run([]));
            const [line] = result.lines;
            expect(line.charges).toEqual([{ ...deposit, amountWithTax: 120 }]);
            expect(line.linePriceWithTax).toBe(1200);
            expect(line.taxLines.map(t => t.amount)).toEqual([220]);
            expect(line.proratedUnitPriceWithTax).toBe(1320);
            expect(snapshot.subTotal).toBe(1100);
            expect(snapshot.subTotalWithTax).toBe(1320);
        });

        // OSS-1825
        it('prices a charge with its own tax lines at their rates', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = orderWithDeposit(ctx);
            order.lines[0].charges = [{ ...deposit, taxLines: [{ ...depositTax[0], amount: 0 }] }];
            const { result, snapshot } = await runner.priceOrder(ctx, order, run([]));
            const [line] = result.lines;
            expect(line.charges).toEqual([{ ...deposit, amountWithTax: 107, taxLines: depositTax }]);
            expect(line.taxLines.map(t => t.amount)).toEqual([200]);
            expect(snapshot.subTotalWithTax).toBe(1307);
        });

        // OSS-1825
        it('keeps the gross amount of a charge on a gross-priced line', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: true });
            const order = testOrder(ctx, [{ listPrice: 1200 }]);
            order.lines[0].charges = [{ ...deposit, amount: 120, amountWithTax: 120 }];
            const { result } = await runner.priceOrder(ctx, order, run([]));
            expect(result.lines[0].charges).toEqual([{ ...deposit, amount: 100, amountWithTax: 120 }]);
            expect(result.lines[0].taxLines.map(t => t.amount)).toEqual([220]);
        });

        // OSS-1825
        it('rounds the tax of a charge with its line with rate-group tax rounding', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax('rate-group');
            const { result, snapshot } = await runner.priceOrder(ctx, orderWithDeposit(ctx), run([]));
            expect(result.lines[0].charges).toEqual([{ ...deposit, amountWithTax: 120 }]);
            expect(result.lines[0].taxLines.map(t => t.amount)).toEqual([220]);
            expect(snapshot.subTotalWithTax).toBe(1320);
        });

        for (const [name, orderLevelTax] of [
            ["taxRounding 'rate-group'", () => 'rate-group' as const],
        ] as const) {
            // OSS-1825 review: the deposit tax is rounded once for the order, not once per line
            it(`rounds the tax of charges with their own tax lines once per group under ${name}`, async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                setTax(orderLevelTax());
                const order = testOrder(ctx, [{ listPrice: 1000 }, { listPrice: 1000 }, { listPrice: 1000 }]);
                for (const l of order.lines) {
                    // 7% of 0.25 is 0.0175: 0.02 per line, but 0.05 for the three together
                    l.charges = [
                        {
                            ...deposit,
                            amount: 25,
                            amountWithTax: 25,
                            taxLines: [{ ...depositTax[0], amount: 0 }],
                        },
                    ];
                }
                const { result, snapshot } = await runner.priceOrder(ctx, order, run([]));
                const chargeTax = result.lines.map(l => l.charges[0].taxLines?.[0].amount);
                expect(chargeTax.reduce((a, b) => (a ?? 0) + (b ?? 0), 0)).toBe(5);
                expect([...chargeTax].sort()).toEqual([1, 2, 2]);
                expect(result.lines.map(l => l.charges[0].amountWithTax - l.charges[0].amount)).toEqual(
                    chargeTax,
                );
                expect(result.lines.map(l => l.taxLines.map(t => t.amount))).toEqual([[200], [200], [200]]);
                expect(snapshot.subTotalWithTax).toBe(3600 + 75 + 5);
            });

            it(`shows promotions the totals rounded once per group under ${name}`, async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                setTax(orderLevelTax());
                const seen: number[] = [];
                const recording = new PromotionCondition({
                    args: {},
                    code: 'recording',
                    description: [{ languageCode: LanguageCode.en, value: '' }],
                    check: (c, o) => {
                        seen.push(o.subTotalWithTax);
                        return false;
                    },
                });
                // 20% of 10.01 is 2.002: 6.00 rounded per line, 6.01 rounded once for the three lines.
                const lines = [{ listPrice: 1001 }, { listPrice: 1001 }, { listPrice: 1001 }];
                await runner.priceOrder(
                    ctx,
                    testOrder(ctx, lines, false),
                    run([orderPromotion(5, recording)]),
                );
                expect(seen.length).toBeGreaterThan(0);
                expect(seen.every(value => value === 3003 + 601)).toBe(true);
            });
        }

        // OSS-1825 review: the totals that promotions test leave the charges out, under both roundings
        for (const [name, orderTax] of [
            ['the default', () => 'line' as const],
            ["taxRounding 'rate-group'", () => 'rate-group' as const],
        ] as const) {
            it(`shows promotions the totals of the goods, without the charges, under ${name}`, async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                setTax(orderTax());
                const seen: Array<[number, number]> = [];
                const recording = new PromotionCondition({
                    args: {},
                    code: 'recording',
                    description: [{ languageCode: LanguageCode.en, value: '' }],
                    check: (c, o) => {
                        seen.push([o.subTotal, o.subTotalWithTax]);
                        return false;
                    },
                });
                const order = orderWithDeposit(ctx);
                order.lines[0].charges.push({
                    adjustmentSource: 'own',
                    description: 'Own tax',
                    amount: 25,
                    amountWithTax: 25,
                    taxLines: [{ ...depositTax[0], amount: 0 }],
                });
                const { snapshot } = await runner.priceOrder(ctx, order, run([orderPromotion(5, recording)]));
                expect([snapshot.subTotal, snapshot.subTotalWithTax]).toEqual([1125, 1347]);
                // Each test of the condition sees the goods without the charges.
                expect(seen).toEqual([
                    [1000, 1200],
                    [1000, 1200],
                    [1000, 1200],
                ]);
            });
        }

        it('throws for a charge that is not on the line or is returned twice', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            setTax(
                undefined,
                strategyTax(o => ({
                    lines: o.lines.map(l => ({
                        orderLineId: l.id,
                        taxLines: vat(200),
                        charges: [
                            { adjustmentSource: 'deposit', taxLines: depositTax },
                            { adjustmentSource: 'deposit', taxLines: depositTax },
                            { adjustmentSource: 'unknown', taxLines: depositTax },
                        ],
                    })),
                    shippingLines: o.shippingLines.map(s => ({ shippingLineId: s.id, taxLines: vat(100) })),
                    surcharges: [],
                })),
            );
            await expect(runner.priceOrder(ctx, orderWithDeposit(ctx), run([]))).rejects.toThrow(
                /charge deposit of OrderLine 1 is returned more than once; charge unknown is not on OrderLine 1/,
            );
        });
    });

    // Review of #6139, finding 4
    it('shows promotions the totals it stores, with rate-group tax rounding', async () => {
        setTax('rate-group');
        const ctx = createRequestContext({ pricesIncludeTax: true });
        const seen: number[] = [];
        const recording = new PromotionCondition({
            args: {},
            code: 'recording',
            description: [{ languageCode: LanguageCode.en, value: '' }],
            check: (c, o) => {
                seen.push(o.subTotalWithTax);
                return false;
            },
        });
        const lines = [{ listPrice: 100 }, { listPrice: 100 }, { listPrice: 100 }];
        const { snapshot } = await runner.priceOrder(
            ctx,
            testOrder(ctx, lines, false),
            run([orderPromotion(5, recording)]),
        );
        // A gross-priced line keeps its gross: 3 x 100.
        expect(snapshot.subTotalWithTax).toBe(300);
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every(value => value === 300)).toBe(true);
    });

    // Review of #6139, finding 8
    it('drops the promotions of an Order without lines, as v3 does', async () => {
        const ctx = createRequestContext({ pricesIncludeTax: false });
        const order = testOrder(ctx, [], false);
        const promotion = orderPromotion(5);
        Object.defineProperty(promotion, 'hasSideEffects', { get: () => true });
        order.promotions = [promotion];
        const { result } = await runner.priceOrder(ctx, order, run([]));
        expect(result.promotions).toEqual([]);
    });

    it('keeps the discounts with freezePromotions', async () => {
        const ctx = createRequestContext({ pricesIncludeTax: false });
        const order = testOrder(ctx, [{ listPrice: 1000, quantity: 2 }]);
        await v3(ctx, order, [itemPromotion(10)]);
        const frozen = await runner.priceOrder(
            ctx,
            order,
            run([itemPromotion(50)], { freezePromotions: true }),
        );
        expect(frozen.result.lines[0].adjustments.map(a => a.amount)).toEqual([-200]);
        expect(frozen.snapshot.subTotal).toBe(1800);
    });

    it('prices the chosen shipping option without switching methods', async () => {
        const ctx = createRequestContext({ pricesIncludeTax: false });
        const order = testOrder(ctx, [{ listPrice: 1000 }]);
        order.shippingLines[0].shippingMethod = {
            id: 'T_2',
            test: () => Promise.resolve(true),
            applyQuotes: () => Promise.resolve([{ price: 700, priceIncludesTax: false, taxRate: 20 }]),
        } as any;
        const { snapshot } = await runner.priceOrder(ctx, order, {
            ...run([], { recalculateShipping: false }),
            shippingSelectionChanged: true,
        });
        expect(snapshot.shipping).toBe(700);
        expect(snapshot.shippingWithTax).toBe(840);
    });
    // OSS-1828: the move to ArrangingPayment is one checkout run
    it('prices the chosen shipping option at checkout, without switching methods', async () => {
        const ctx = createRequestContext({ pricesIncludeTax: false });
        const order = testOrder(ctx, [{ listPrice: 1000 }]);
        order.shippingLines[0].shippingMethod = {
            id: 'T_2',
            test: () => Promise.resolve(true),
            applyQuotes: () => Promise.resolve([{ price: 700, priceIncludesTax: false, taxRate: 20 }]),
        } as any;
        const { snapshot, result } = await runner.priceOrder(ctx, order, {
            ...run([]),
            reason: 'checkout',
        });
        expect(snapshot.shipping).toBe(700);
        expect(snapshot.shippingWithTax).toBe(840);
        expect(result.problems ?? []).toEqual([]);
    });

    it('reports a chosen shipping method that is no longer eligible at checkout', async () => {
        const ctx = createRequestContext({ pricesIncludeTax: false });
        const order = testOrder(ctx, [{ listPrice: 1000 }]);
        order.shippingLines[0].shippingMethod = {
            id: 'T_2',
            test: () => Promise.resolve(false),
            applyQuotes: () => Promise.resolve([]),
        } as any;
        const { result } = await runner.priceOrder(ctx, order, { ...run([]), reason: 'checkout' });
        expect(result.problems?.map(p => p.code)).toEqual(['SHIPPING_METHOD_INELIGIBLE']);
    });
    // A layer that adds a charge or an adjustment to a line, or a discount to a shipping line, as
    // the order pricing guide describes, gets it once per run: its parts from the last run don't
    // come back into the next run's input.
    describe('the parts that a layer adds', () => {
        const share = (t: { description: string; taxRate: number }, amount: number) => ({
            description: t.description,
            taxRate: t.taxRate,
            amount,
        });

        class PartsLayer extends StrategyLayer.passThrough<OrderPricingStrategy>() {
            static priority = 500;
            static charge: 'untaxed' | 'taxedLikeLine' | 'none' = 'untaxed';
            static adjustment = false;
            static shippingDiscount = false;
            static twice = false;
            /** The tax of a deposit taxed like its line, on the line's tax line of this index */
            static depositTax = { amount: 100, taxLine: 0 };
            async priceOrder(ctx: RequestContext, input: OrderPricingInput) {
                const result = await this.inner.priceOrder(ctx, input);
                return {
                    ...result,
                    lines: result.lines.map(line => {
                        const taxed = PartsLayer.charge === 'taxedLikeLine';
                        const first = line.taxLines[0];
                        const depositLine = line.taxLines[PartsLayer.depositTax.taxLine];
                        // The tax of the parts taxed like the line goes into its first tax line
                        const loyaltyTax = PartsLayer.adjustment ? -20 : 0;
                        const depositTax = taxed ? PartsLayer.depositTax.amount : 0;
                        const deposit = {
                            adjustmentSource: 'DEPOSIT',
                            description: 'Deposit',
                            amount: 500,
                            amountWithTax: 500 + depositTax,
                            ...(taxed
                                ? { lineTaxLines: [share(depositLine, depositTax)] }
                                : { taxLines: [] }),
                        };
                        return {
                            ...line,
                            adjustments: [
                                ...line.adjustments,
                                ...(PartsLayer.adjustment
                                    ? [
                                          {
                                              adjustmentSource: 'LOYALTY',
                                              type: AdjustmentType.OTHER,
                                              description: 'Loyalty discount',
                                              amount: -100,
                                              amountWithTax: -120,
                                              lineTaxLines: [share(first, -20)],
                                          },
                                      ]
                                    : []),
                            ],
                            charges: [
                                ...line.charges,
                                ...(PartsLayer.charge === 'none' ? [] : [deposit]),
                                ...(PartsLayer.twice ? [deposit] : []),
                            ],
                            taxLines: line.taxLines.map((t, i) => ({
                                ...t,
                                amount:
                                    t.amount +
                                    (i === 0 ? loyaltyTax : 0) +
                                    (i === PartsLayer.depositTax.taxLine ? depositTax : 0),
                            })),
                        };
                    }),
                    shippingLines: result.shippingLines.map(sl =>
                        PartsLayer.shippingDiscount
                            ? {
                                  ...sl,
                                  discounts: [
                                      ...sl.discounts,
                                      {
                                          adjustmentSource: 'FREIGHT_DEAL',
                                          type: AdjustmentType.OTHER,
                                          description: 'Freight deal',
                                          amount: -100,
                                          amountWithTax: -120,
                                          lineTaxLines: [share(sl.taxLines[0], -20)],
                                      },
                                  ],
                                  taxLines: sl.taxLines.map((t, i) =>
                                      i === 0 ? { ...t, amount: t.amount - 20 } : t,
                                  ),
                              }
                            : sl,
                    ),
                };
            }
        }

        /** Adds an untaxed deposit to the lines of its input, before the strategy inside prices them. */
        class InputLayer extends StrategyLayer.passThrough<OrderPricingStrategy>() {
            static priority = 500;
            static taxLines: [] | undefined = [];
            async priceOrder(ctx: RequestContext, input: OrderPricingInput) {
                for (const line of input.order.lines) {
                    line.charges = [
                        ...(line.charges ?? []),
                        {
                            adjustmentSource: 'DEPOSIT',
                            description: 'Deposit',
                            amount: 500,
                            amountWithTax: 500,
                            ...(InputLayer.taxLines ? { taxLines: InputLayer.taxLines } : {}),
                        },
                    ];
                }
                return this.inner.priceOrder(ctx, input);
            }
        }

        beforeEach(() => {
            PartsLayer.charge = 'untaxed';
            PartsLayer.adjustment = false;
            PartsLayer.shippingDiscount = false;
            PartsLayer.twice = false;
            PartsLayer.depositTax = { amount: 100, taxLine: 0 };
            InputLayer.taxLines = [];
        });

        async function layered(layer: typeof PartsLayer | typeof InputLayer = PartsLayer) {
            const strategy = composeStrategy(layer, new DefaultOrderPricingStrategy());
            await strategy.init?.(injector);
            return strategy;
        }

        async function priceAndStore(
            ctx: RequestContext,
            order: Order,
            strategy: OrderPricingStrategy,
            promotions: Promotion[] = [],
        ) {
            const { snapshot } = await runner.priceAndStore(ctx, order, run(promotions), strategy);
            return snapshot;
        }

        /** Places the order after its first run, then prices it 3 more times. */
        async function placeAndPriceAgain(
            ctx: RequestContext,
            order: Order,
            strategy: OrderPricingStrategy,
            changeTax: () => void,
        ) {
            const first = await priceAndStore(ctx, order, strategy);
            order.orderPlacedAt = new Date();
            order.lines.forEach(line => (line.orderPlacedQuantity = line.quantity));
            changeTax();
            const runs = [];
            for (let i = 0; i < 3; i++) {
                runs.push(await priceAndStore(ctx, order, strategy));
            }
            return { first, runs };
        }

        const taxOf = (lineTax: number[], shippingTax = 100) =>
            strategyTax(o => ({
                lines: o.lines.map((l, i) => ({ orderLineId: l.id, taxLines: vat(lineTax[i]) })),
                shippingLines: o.shippingLines.map(sl => ({
                    shippingLineId: sl.id,
                    taxLines: vat(shippingTax),
                })),
                surcharges: [],
            }));

        it('adds an untaxed charge once, and it stays untaxed on later runs', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const strategy = await layered();
            const order = testOrder(ctx, [{ listPrice: 1000 }]);
            const first = await priceAndStore(ctx, order, strategy);
            expect(first.lines[0].charges).toEqual([
                {
                    adjustmentSource: 'DEPOSIT',
                    description: 'Deposit',
                    amount: 500,
                    amountWithTax: 500,
                    taxLines: [],
                    source: 'PRICING',
                },
            ]);
            for (let i = 0; i < 3; i++) {
                const next = await priceAndStore(ctx, order, strategy);
                expect(next.lines[0]).toEqual(first.lines[0]);
                expect(next.subTotal).toBe(first.subTotal);
                expect(next.totalWithTax).toBe(first.totalWithTax);
            }
        });

        it('adds an adjustment and a charge taxed like the line once', async () => {
            PartsLayer.charge = 'taxedLikeLine';
            PartsLayer.adjustment = true;
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const strategy = await layered();
            const order = testOrder(ctx, [{ listPrice: 1000 }]);
            const first = await priceAndStore(ctx, order, strategy);
            expect(first.lines[0].adjustments.map(a => [a.adjustmentSource, a.source])).toEqual([
                ['LOYALTY', 'PRICING'],
            ]);
            expect(first.lines[0].proratedLinePrice).toBe(1400);
            expect(first.lines[0].proratedLinePriceWithTax).toBe(1680);
            for (let i = 0; i < 3; i++) {
                const next = await priceAndStore(ctx, order, strategy);
                expect(next.lines[0]).toEqual(first.lines[0]);
                expect(next.totalWithTax).toBe(first.totalWithTax);
            }
        });

        it('keeps the totals of a placed order that is priced again', async () => {
            PartsLayer.charge = 'taxedLikeLine';
            PartsLayer.adjustment = true;
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const strategy = await layered();
            setTax(undefined, taxOf([401, 141]));
            const order = testOrder(ctx, [{ listPrice: 1000, quantity: 2 }, { listPrice: 700 }]);
            // The placed order keeps the tax it was paid with, when the tax service answers differently
            const { first, runs } = await placeAndPriceAgain(ctx, order, strategy, () =>
                setTax(undefined, taxOf([405, 145])),
            );
            expect(first.lines.map(l => l.proratedLinePriceWithTax - l.proratedLinePrice)).toEqual([
                481, 221,
            ]);
            for (const next of runs) {
                expect(next.lines).toEqual(first.lines);
                expect(next.taxSummary).toEqual(first.taxSummary);
                expect(next.totalWithTax).toBe(first.totalWithTax);
            }
        });

        it('keeps the paid tax of each of two tax lines at the same rate', async () => {
            PartsLayer.charge = 'taxedLikeLine';
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const strategy = await layered();
            const twoRates = (a: number, b: number) => {
                const lineTax = strategyTax(o => ({
                    lines: o.lines.map(l => ({
                        orderLineId: l.id,
                        taxLines: [
                            { description: 'A', taxRate: 10, amount: a },
                            { description: 'B', taxRate: 10, amount: b },
                        ],
                    })),
                    shippingLines: o.shippingLines.map(sl => ({ shippingLineId: sl.id, taxLines: vat(100) })),
                    surcharges: [],
                }));
                (lineTax as any).calculate = () => [
                    { description: 'A', taxRate: 10 },
                    { description: 'B', taxRate: 10 },
                ];
                return lineTax;
            };
            setTax(undefined, twoRates(100, 100));
            const order = testOrder(ctx, [{ listPrice: 1000 }]);
            const { first, runs } = await placeAndPriceAgain(ctx, order, strategy, () =>
                setTax(undefined, twoRates(101, 99)),
            );
            // The deposit's tax of 100 is on A, as the layer put it
            expect(first.lines[0].taxLines.map(t => [t.description, t.amount])).toEqual([
                ['A', 200],
                ['B', 100],
            ]);
            for (const next of runs) {
                expect(next.lines[0].taxLines).toEqual(first.lines[0].taxLines);
                expect(next.taxSummary).toEqual(first.taxSummary);
            }
        });

        it('cancels units of a line with a part taxed at two rates, and prices it again', async () => {
            PartsLayer.charge = 'taxedLikeLine';
            // The deposit's tax is all on the 0% tax line, which holds none of the line's own tax
            PartsLayer.depositTax = { amount: 50, taxLine: 1 };
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const strategy = await layered();
            const lineTax = new DefaultTaxLineCalculationStrategy();
            (lineTax as any).calculate = () => [
                { description: 'A', taxRate: 20 },
                { description: 'B', taxRate: 0 },
            ];
            setTax(undefined, lineTax);
            // A promotion leaves a line value that the quantity doesn't divide
            const promotions = [itemPromotion(33)];
            const order = testOrder(ctx, [{ listPrice: 1, quantity: 6 }]);
            await priceAndStore(ctx, order, strategy, promotions);
            order.orderPlacedAt = new Date();
            order.lines.forEach(line => (line.orderPlacedQuantity = line.quantity));
            const pricing = await runner.priceCancellation(ctx, order, {
                cancelled: [{ orderLineId: order.lines[0].id, quantity: 2 }],
                cancelShipping: false,
            });
            if ('increase' in pricing) {
                throw new Error('Expected the cancellation to lower the order');
            }
            order.lines[0].quantity -= 2;
            storeOrderPriceSnapshot(order, order, pricing.snapshot);
            const [cancelled] = pricing.snapshot.lines;
            // The scaled share of the deposit never exceeds the scaled tax line that holds it
            expect(cancelled.taxLines.map(t => [t.description, t.amount])).toEqual([
                ['A', 0],
                ['B', 34],
            ]);
            expect(cancelled.charges[0].lineTaxLines?.map(t => [t.description, t.amount])).toEqual([
                ['B', 34],
            ]);
            for (let i = 0; i < 2; i++) {
                const next = await priceAndStore(ctx, order, strategy, promotions);
                expect(next.lines[0].charges.map(c => [c.amount, c.amountWithTax])).toEqual([[500, 550]]);
                // The layer adds the whole deposit again, with its share of 50 on B
                expect(next.lines[0].taxLines.map(t => [t.description, t.amount])).toEqual([
                    ['A', 1],
                    ['B', 50],
                ]);
            }
        });

        it('adds a shipping discount once, and a placed order keeps its paid tax', async () => {
            PartsLayer.charge = 'none';
            PartsLayer.shippingDiscount = true;
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const strategy = await layered();
            setTax(undefined, taxOf([200], 100));
            const order = testOrder(ctx, [{ listPrice: 1000 }]);
            const { first, runs } = await placeAndPriceAgain(ctx, order, strategy, () =>
                setTax(undefined, taxOf([200], 105)),
            );
            expect(first.shippingLines[0].discounts.map(d => [d.adjustmentSource, d.source])).toEqual([
                ['FREIGHT_DEAL', 'PRICING'],
            ]);
            expect(first.shippingLines[0].discountedPriceWithTax).toBe(480);
            for (const next of runs) {
                expect(next.shippingLines).toEqual(first.shippingLines);
                expect(next.totalWithTax).toBe(first.totalWithTax);
            }
        });

        it('drops a part that the layer no longer returns', async () => {
            PartsLayer.adjustment = true;
            PartsLayer.shippingDiscount = true;
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const strategy = await layered();
            const order = testOrder(ctx, [{ listPrice: 1000 }]);
            await priceAndStore(ctx, order, strategy);
            PartsLayer.charge = 'none';
            PartsLayer.adjustment = false;
            PartsLayer.shippingDiscount = false;
            const next = await priceAndStore(ctx, order, strategy);
            expect(next.lines[0].charges).toEqual([]);
            expect(next.lines[0].adjustments).toEqual([]);
            expect(next.shippingLines[0].discounts).toEqual([]);
            expect(next.lines[0].proratedLinePrice).toBe(1000);
            expect(next.lines[0].proratedLinePriceWithTax).toBe(1200);
        });

        it('adds a charge once that a layer puts on the lines of its input', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const strategy = await layered(InputLayer);
            const order = testOrder(ctx, [{ listPrice: 1000 }]);
            const first = await priceAndStore(ctx, order, strategy);
            expect(first.lines[0].charges.map(c => [c.adjustmentSource, c.source])).toEqual([
                ['DEPOSIT', 'PRICING'],
            ]);
            for (let i = 0; i < 3; i++) {
                const next = await priceAndStore(ctx, order, strategy);
                expect(next.lines[0]).toEqual(first.lines[0]);
                expect(next.subTotal).toBe(first.subTotal);
            }
        });

        it('rejects a part taxed like its line without its share of the tax lines', async () => {
            InputLayer.taxLines = undefined;
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const strategy = await layered(InputLayer);
            await expect(
                runner.priceOrder(ctx, testOrder(ctx, [{ listPrice: 1000 }]), run([]), strategy),
            ).rejects.toThrow(/DEPOSIT: its tax of 100 is in the tax lines of its line/);
        });

        it('rejects a charge that is on a line twice', async () => {
            PartsLayer.twice = true;
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const strategy = await layered();
            await expect(
                runner.priceOrder(ctx, testOrder(ctx, [{ listPrice: 1000 }]), run([]), strategy),
            ).rejects.toThrow(/charge DEPOSIT is on the line more than once/);
        });
    });

    // An empty taxLines array is a charge without tax, whatever the rounding
    it.each(['line', 'rate-group'] as const)(
        'prices a charge with no tax lines as untaxed (%s)',
        async taxRounding => {
            setTax(taxRounding);
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = testOrder(ctx, [{ listPrice: 1000 }]);
            order.lines[0].charges = [
                {
                    adjustmentSource: 'ECO',
                    description: 'Eco fee',
                    amount: 100,
                    amountWithTax: 100,
                    taxLines: [],
                },
            ];
            const { snapshot } = await runner.priceOrder(ctx, order, run([]));
            expect(snapshot.lines[0].charges[0].amountWithTax).toBe(100);
            expect(snapshot.lines[0].taxLines.map(t => t.amount)).toEqual([200]);
            expect(snapshot.subTotalWithTax).toBe(1300);
        },
    );
});
