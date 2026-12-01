import { Test } from '@nestjs/testing';
import { AdjustmentType, LanguageCode, TaxLine } from '@vendure/common/lib/generated-types';
import { summate } from '@vendure/common/lib/shared-utils';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { PromotionItemAction, PromotionOrderAction, PromotionShippingAction } from '../../../config';
import { ensureConfigLoaded } from '../../../config/config-helpers';
import { ConfigService } from '../../../config/config.service';
import { MockConfigService } from '../../../config/config.service.mock';
import { DefaultOrderLineDiscountDistributionStrategy } from '../../../config/order/default-order-line-discount-distribution-strategy';
import { OrderLineDiscountDistributionStrategy } from '../../../config/order/order-line-discount-distribution-strategy';
import { PromotionAction } from '../../../config/promotion/promotion-action';
import { PromotionCondition } from '../../../config/promotion/promotion-condition';
import { DefaultOrderTaxCalculationStrategy } from '../../../config/tax/default-order-tax-calculation-strategy';
import { DefaultTaxLineCalculationStrategy } from '../../../config/tax/default-tax-line-calculation-strategy';
import { DefaultTaxZoneStrategy } from '../../../config/tax/default-tax-zone-strategy';
import { OrderLevelTaxCalculationStrategy } from '../../../config/tax/order-level-tax-calculation-strategy';
import {
    CalculateTaxLinesArgs,
    OrderTaxLinesResult,
    TaxLineCalculationStrategy,
} from '../../../config/tax/tax-line-calculation-strategy';
import { Promotion } from '../../../entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';
import { EventBus } from '../../../event-bus/event-bus';
import {
    createOrder,
    createRequestContext,
    MockTaxRateService,
    taxCategoryReduced,
    taxCategoryStandard,
    taxCategoryZero,
} from '../../../testing/order-test-utils';
import { ShippingMethodService } from '../../services/shipping-method.service';
import { TaxRateService } from '../../services/tax-rate.service';
import { ZoneService } from '../../services/zone.service';
import { ListQueryBuilder } from '../list-query-builder/list-query-builder';
import { capShippingDiscounts } from '../order-pricing/order-pricing-steps';
import { ShippingCalculator } from '../shipping-calculator/shipping-calculator';

import { OrderCalculator } from './order-calculator';

const mockShippingMethodId = 'T_1';

describe('OrderCalculator', () => {
    let orderCalculator: OrderCalculator;
    let mockConfigService: MockConfigService;

    beforeAll(async () => {
        await ensureConfigLoaded();
        const module = await createTestModule();
        orderCalculator = module.get(OrderCalculator);
        mockConfigService = module.get<ConfigService, MockConfigService>(ConfigService);
        mockConfigService.taxOptions = {
            taxZoneStrategy: new DefaultTaxZoneStrategy(),
            taxLineCalculationStrategy: new DefaultTaxLineCalculationStrategy(),
            orderTaxCalculationStrategy: new DefaultOrderTaxCalculationStrategy(),
        };
    });

    describe('taxes', () => {
        it('single line', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [
                    {
                        listPrice: 123,
                        taxCategory: taxCategoryStandard,
                        quantity: 1,
                    },
                ],
            });
            await orderCalculator.applyPriceAdjustments(ctx, order, []);

            expect(order.subTotal).toBe(123);
            expect(order.subTotalWithTax).toBe(148);
        });

        it('single line, multiple items', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [
                    {
                        listPrice: 123,
                        taxCategory: taxCategoryStandard,
                        quantity: 3,
                    },
                ],
            });
            await orderCalculator.applyPriceAdjustments(ctx, order, []);

            expect(order.subTotal).toBe(369);
            expect(order.subTotalWithTax).toBe(443);
        });

        it('re-taxes every line when the shipping country changes, with no updated lines', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [{ listPrice: 100, taxCategory: taxCategoryStandard, quantity: 1 }],
            });
            await orderCalculator.applyPriceAdjustments(ctx, order, []);
            expect(order.lines[0].taxRate).toBe(20);
            expect(order.taxCountryCode).toBe('');

            order.shippingAddress = { countryCode: 'XC' };
            await orderCalculator.applyPriceAdjustments(ctx, order, []);
            expect(order.lines[0].taxRate).toBe(19);
            expect(order.taxCountryCode).toBe('XC');

            order.shippingAddress = {};
            await orderCalculator.applyPriceAdjustments(ctx, order, []);
            expect(order.lines[0].taxRate).toBe(20);
        });

        it('keeps the taxes of an Order not calculated since taxCountryCode was added', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [{ listPrice: 100, taxCategory: taxCategoryStandard, quantity: 1 }],
            });
            await orderCalculator.applyPriceAdjustments(ctx, order, []);
            // An Order placed before the column existed: tax Zone set, no tax country.
            // Spike A (OSS-1605): placed explicitly. Since v4 a cart takes the current rates on
            // every line, and only a placed Order keeps the rates it was paid with (RFC 6.3).
            order.orderPlacedAt = new Date();
            order.taxCountryCode = null;
            order.shippingAddress = { countryCode: 'XC' };
            await orderCalculator.applyPriceAdjustments(ctx, order, []);
            expect(order.lines[0].taxRate).toBe(20);
            expect(order.taxCountryCode).toBe('XC');
        });

        it('reports no tax change for an Order not calculated yet, such as a new seller Order', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [{ listPrice: 100, taxCategory: taxCategoryStandard, quantity: 1 }],
            });
            expect(await orderCalculator.taxTargetChangedSinceLastCalculation(ctx, order)).toBe(false);
            await orderCalculator.applyPriceAdjustments(ctx, order, []);
            expect(await orderCalculator.taxTargetChangedSinceLastCalculation(ctx, order)).toBe(false);
            order.shippingAddress = { countryCode: 'XC' };
            expect(await orderCalculator.taxTargetChangedSinceLastCalculation(ctx, order)).toBe(true);
        });

        describe('convertInitialListPrice()', () => {
            // The default Zone's standard rate is 20%: 9.99 gross is 8.33 net (8.325 rounded).
            function lineAddedAt(initialListPrice: number, listPriceIncludesTax: boolean) {
                const ctx = createRequestContext({ pricesIncludeTax: true });
                const order = createOrder({
                    ctx,
                    lines: [{ listPrice: initialListPrice, taxCategory: taxCategoryStandard, quantity: 1 }],
                });
                const line = order.lines[0];
                line.initialListPrice = initialListPrice;
                line.listPriceIncludesTax = listPriceIncludesTax;
                return { ctx, line };
            }

            it('converts a gross price to net', async () => {
                const { ctx, line } = lineAddedAt(999, true);
                await orderCalculator.convertInitialListPrice(ctx, line, {
                    price: 833,
                    priceIncludesTax: false,
                });
                expect(line.initialListPrice).toBe(833);
            });

            it('converts an unchanged net price back to the exact gross price', async () => {
                const { ctx, line } = lineAddedAt(833, false);
                await orderCalculator.convertInitialListPrice(ctx, line, {
                    price: 999,
                    priceIncludesTax: true,
                });
                expect(line.initialListPrice).toBe(999);
            });

            it('converts a net price to gross when the price changed, within one unit', async () => {
                const { ctx, line } = lineAddedAt(833, false);
                await orderCalculator.convertInitialListPrice(ctx, line, {
                    price: 1200,
                    priceIncludesTax: true,
                });
                expect(line.initialListPrice).toBe(1000);
            });

            it('leaves a price in the same form unchanged', async () => {
                const { ctx, line } = lineAddedAt(999, true);
                await orderCalculator.convertInitialListPrice(ctx, line, {
                    price: 1200,
                    priceIncludesTax: true,
                });
                expect(line.initialListPrice).toBe(999);
            });
        });

        describe('TaxZoneStrategy.determineTaxCountryCode()', () => {
            const defaultTaxOptions = () => ({
                taxLineCalculationStrategy: new DefaultTaxLineCalculationStrategy(),
                orderTaxCalculationStrategy: new DefaultOrderTaxCalculationStrategy(),
            });

            afterEach(() => {
                mockConfigService.taxOptions = {
                    taxZoneStrategy: new DefaultTaxZoneStrategy(),
                    ...defaultTaxOptions(),
                };
            });

            it('applies no country rate when it returns undefined', async () => {
                class NoCountryTaxZoneStrategy extends DefaultTaxZoneStrategy {
                    determineTaxCountryCode() {
                        return undefined;
                    }
                }
                mockConfigService.taxOptions = {
                    taxZoneStrategy: new NoCountryTaxZoneStrategy(),
                    ...defaultTaxOptions(),
                };
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createOrder({
                    ctx,
                    lines: [{ listPrice: 100, taxCategory: taxCategoryStandard, quantity: 1 }],
                });
                order.shippingAddress = { countryCode: 'XC' };
                await orderCalculator.applyPriceAdjustments(ctx, order, []);

                // The zone rate, not the 19% country rate for XC
                expect(order.lines[0].taxRate).toBe(20);
                expect(order.taxCountryCode).toBe('');
            });

            it('applies the country rate of the country it returns', async () => {
                class BillingCountryTaxZoneStrategy extends DefaultTaxZoneStrategy {
                    determineTaxCountryCode(
                        _ctx: RequestContext,
                        _channel: unknown,
                        _zone: unknown,
                        o?: Order,
                    ) {
                        return o?.billingAddress?.countryCode;
                    }
                }
                mockConfigService.taxOptions = {
                    taxZoneStrategy: new BillingCountryTaxZoneStrategy(),
                    ...defaultTaxOptions(),
                };
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createOrder({
                    ctx,
                    lines: [{ listPrice: 100, taxCategory: taxCategoryStandard, quantity: 1 }],
                });
                order.shippingAddress = {};
                order.billingAddress = { countryCode: 'XC' };
                await orderCalculator.applyPriceAdjustments(ctx, order, []);
                expect(order.lines[0].taxRate).toBe(19);
                expect(order.taxCountryCode).toBe('XC');

                order.billingAddress = {};
                await orderCalculator.applyPriceAdjustments(ctx, order, []);
                expect(order.lines[0].taxRate).toBe(20);
                expect(order.taxCountryCode).toBe('');
            });
        });

        it('resets totals when lines array is empty', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [],
                subTotal: 148,
            });
            await orderCalculator.applyPriceAdjustments(ctx, order, []);

            expect(order.subTotal).toBe(0);
        });
    });

    describe('shipping', () => {
        it('prices exclude tax', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [
                    {
                        listPrice: 100,
                        taxCategory: taxCategoryStandard,
                        quantity: 1,
                    },
                ],
            });
            order.shippingLines = [
                new ShippingLine({
                    shippingMethodId: mockShippingMethodId,
                }),
            ];
            await orderCalculator.applyPriceAdjustments(ctx, order, []);

            expect(order.subTotal).toBe(100);
            expect(order.shipping).toBe(500);
            expect(order.shippingWithTax).toBe(600);
            expect(order.total).toBe(order.subTotal + 500);
            expect(order.totalWithTax).toBe(order.subTotalWithTax + 600);
            assertOrderTotalsAddUp(order);
        });

        it('prices include tax', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: true });
            const order = createOrder({
                ctx,
                lines: [
                    {
                        listPrice: 100,
                        taxCategory: taxCategoryStandard,
                        quantity: 1,
                    },
                ],
            });
            order.shippingLines = [
                new ShippingLine({
                    shippingMethodId: mockShippingMethodId,
                }),
            ];
            await orderCalculator.applyPriceAdjustments(ctx, order, []);

            expect(order.subTotal).toBe(83);
            expect(order.shipping).toBe(417);
            expect(order.shippingWithTax).toBe(500);
            expect(order.total).toBe(order.subTotal + 417);
            expect(order.totalWithTax).toBe(order.subTotalWithTax + 500);
            assertOrderTotalsAddUp(order);
        });

        it('multiple shipping lines', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [
                    {
                        listPrice: 100,
                        taxCategory: taxCategoryStandard,
                        quantity: 1,
                    },
                ],
            });
            order.shippingLines = [
                new ShippingLine({
                    shippingMethodId: mockShippingMethodId,
                }),
                new ShippingLine({
                    shippingMethodId: mockShippingMethodId,
                }),
            ];
            await orderCalculator.applyPriceAdjustments(ctx, order, []);

            expect(order.shippingLines.length).toBe(2);
            expect(order.subTotal).toBe(100);
            expect(order.shipping).toBe(1000);
            expect(order.shippingWithTax).toBe(1200);
            expect(order.total).toBe(order.subTotal + 1000);
            expect(order.totalWithTax).toBe(order.subTotalWithTax + 1200);
            assertOrderTotalsAddUp(order);
        });

        it('removes shipping line when shipping method no longer exists', async () => {
            const deletedShippingMethodId = 'T_deleted';
            const module = await Test.createTestingModule({
                providers: [
                    OrderCalculator,
                    RequestContextCacheService,
                    { provide: TaxRateService, useClass: MockTaxRateService },
                    { provide: ShippingCalculator, useValue: { getEligibleShippingMethods: () => [] } },
                    {
                        provide: ShippingMethodService,
                        useValue: {
                            findOne: (requestCtx: RequestContext, id: string) => {
                                if (id === deletedShippingMethodId) {
                                    return undefined;
                                }
                                return {
                                    id: mockShippingMethodId,
                                    test: () => true,
                                    applyQuotes() {
                                        return [
                                            {
                                                price: 500,
                                                priceIncludesTax: requestCtx.channel.pricesIncludeTax,
                                                taxRate: 20,
                                            },
                                        ];
                                    },
                                };
                            },
                        },
                    },
                    { provide: ListQueryBuilder, useValue: {} },
                    { provide: ConfigService, useClass: MockConfigService },
                    { provide: EventBus, useValue: { publish: () => ({}) } },
                    { provide: ZoneService, useValue: { getAllWithMembers: () => [] } },
                ],
            }).compile();

            const calc = module.get(OrderCalculator);
            const localConfigService = module.get<ConfigService, MockConfigService>(ConfigService);
            localConfigService.taxOptions = {
                taxZoneStrategy: new DefaultTaxZoneStrategy(),
                taxLineCalculationStrategy: new DefaultTaxLineCalculationStrategy(),
                orderTaxCalculationStrategy: new DefaultOrderTaxCalculationStrategy(),
            };

            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [
                    {
                        listPrice: 100,
                        taxCategory: taxCategoryStandard,
                        quantity: 1,
                    },
                ],
            });
            order.shippingLines = [
                new ShippingLine({
                    shippingMethodId: deletedShippingMethodId,
                }),
            ];

            await calc.applyPriceAdjustments(ctx, order, []);

            expect(order.shippingLines.length).toBe(0);
            expect(order.shipping).toBe(0);
            expect(order.shippingWithTax).toBe(0);
            assertOrderTotalsAddUp(order);
        });
    });

    describe('promotions', () => {
        const alwaysTrueCondition = new PromotionCondition({
            args: {},
            code: 'always_true_condition',
            description: [{ languageCode: LanguageCode.en, value: '' }],
            check() {
                return true;
            },
        });

        const orderTotalCondition = new PromotionCondition({
            args: { minimum: { type: 'int' } },
            code: 'order_total_condition',
            description: [{ languageCode: LanguageCode.en, value: '' }],
            check(ctx, order, args) {
                const threshold = ctx.channel.pricesIncludeTax ? order.subTotalWithTax : order.subTotal;
                return args.minimum <= threshold;
            },
        });

        const fixedPriceItemAction = new PromotionItemAction({
            code: 'fixed_price_item_action',
            description: [{ languageCode: LanguageCode.en, value: '' }],
            args: {},
            execute(ctx, item) {
                return -item.unitPrice + 42;
            },
        });

        const fixedPriceOrderAction = new PromotionOrderAction({
            code: 'fixed_price_order_action',
            description: [{ languageCode: LanguageCode.en, value: '' }],
            args: {},
            execute(ctx, order) {
                return (ctx.channel.pricesIncludeTax ? -order.subTotalWithTax : -order.subTotal) + 420;
            },
        });

        const fixedDiscountOrderAction = new PromotionOrderAction({
            code: 'fixed_discount_order_action',
            description: [{ languageCode: LanguageCode.en, value: '' }],
            args: {},
            execute(ctx, order) {
                const discount = -500;
                return discount;
            },
        });

        const percentageItemAction = new PromotionItemAction({
            code: 'percentage_item_action',
            description: [{ languageCode: LanguageCode.en, value: '' }],
            args: { discount: { type: 'int' } },
            async execute(ctx, orderLine, args) {
                const unitPrice = ctx.channel.pricesIncludeTax
                    ? orderLine.unitPriceWithTax
                    : orderLine.unitPrice;
                return -unitPrice * (args.discount / 100);
            },
        });

        const percentageOrderAction = new PromotionOrderAction({
            code: 'percentage_order_action',
            description: [{ languageCode: LanguageCode.en, value: '' }],
            args: { discount: { type: 'int' } },
            execute(ctx, order, args) {
                const orderTotal = ctx.channel.pricesIncludeTax ? order.subTotalWithTax : order.subTotal;
                return -orderTotal * (args.discount / 100);
            },
        });

        const freeShippingAction = new PromotionShippingAction({
            code: 'free_shipping',
            description: [{ languageCode: LanguageCode.en, value: 'Free shipping' }],
            args: {},
            execute(ctx, shippingLine, order, args) {
                return ctx.channel.pricesIncludeTax ? -shippingLine.priceWithTax : -shippingLine.price;
            },
        });

        it('empty string couponCode does not prevent promotion being applied', async () => {
            const hasEmptyStringCouponCode = new Promotion({
                id: 2,
                name: 'Has empty string couponCode',
                couponCode: '',
                conditions: [
                    {
                        code: orderTotalCondition.code,
                        args: [{ name: 'minimum', value: '10' }],
                    },
                ],
                promotionConditions: [orderTotalCondition],
                actions: [
                    {
                        code: percentageOrderAction.code,
                        args: [{ name: 'discount', value: '10' }],
                    },
                ],
                promotionActions: [percentageOrderAction],
            });

            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [
                    {
                        listPrice: 100,
                        taxCategory: taxCategoryStandard,
                        quantity: 1,
                    },
                ],
            });
            await orderCalculator.applyPriceAdjustments(ctx, order, [hasEmptyStringCouponCode]);

            expect(order.discounts.length).toBe(1);
            expect(order.discounts[0].description).toBe(hasEmptyStringCouponCode.name);
        });

        describe('OrderItem-level discounts', () => {
            describe('percentage items discount', () => {
                const promotion = new Promotion({
                    id: 1,
                    name: '50% off each item',
                    conditions: [{ code: alwaysTrueCondition.code, args: [] }],
                    promotionConditions: [alwaysTrueCondition],
                    actions: [
                        {
                            code: percentageItemAction.code,
                            args: [{ name: 'discount', value: '50' }],
                        },
                    ],
                    promotionActions: [percentageItemAction],
                });

                it('prices exclude tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 8333,
                                taxCategory: taxCategoryStandard,
                                quantity: 1,
                            },
                        ],
                    });
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion], [order.lines[0]]);

                    expect(order.subTotal).toBe(4167);
                    expect(order.subTotalWithTax).toBe(5000);
                    expect(order.lines[0].adjustments.length).toBe(1);
                    expect(order.lines[0].adjustments[0].description).toBe('50% off each item');
                    expect(order.totalWithTax).toBe(5000);
                    assertOrderTotalsAddUp(order);
                });

                it('prices include tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: true });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 1400,
                                taxCategory: taxCategoryStandard,
                                quantity: 1,
                            },
                            {
                                listPrice: 650,
                                taxCategory: taxCategoryReduced,
                                quantity: 2,
                            },
                        ],
                    });
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion], [order.lines[0]]);

                    expect(order.subTotal).toBe(1174);
                    expect(order.subTotalWithTax).toBe(1350);
                    expect(order.lines[0].adjustments.length).toBe(1);
                    expect(order.lines[0].adjustments[0].description).toBe('50% off each item');
                    expect(order.totalWithTax).toBe(1350);
                    assertOrderTotalsAddUp(order);
                });
            });

            describe('item discount behind an order total condition, calculated repeatedly (#5605)', () => {
                const createPromotion = (minimum: number) =>
                    new Promotion({
                        id: 1,
                        name: '50% off each item over a minimum',
                        conditions: [
                            {
                                code: orderTotalCondition.code,
                                args: [{ name: 'minimum', value: minimum.toString() }],
                            },
                        ],
                        promotionConditions: [orderTotalCondition],
                        actions: [
                            {
                                code: percentageItemAction.code,
                                args: [{ name: 'discount', value: '50' }],
                            },
                        ],
                        promotionActions: [percentageItemAction],
                    });

                async function calculateRepeatedly(listPrices: number[], minimum: number, passes: number) {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = createOrder({
                        ctx,
                        lines: listPrices.map(listPrice => ({
                            listPrice,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        })),
                    });
                    const promotion = createPromotion(minimum);
                    const results: Array<{ subTotal: number; discounted: boolean[] }> = [];
                    for (let i = 0; i < passes; i++) {
                        await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);
                        results.push({
                            subTotal: order.subTotal,
                            discounted: order.lines.map(line => line.adjustments.length > 0),
                        });
                    }
                    return results;
                }

                it('only the first line is discounted and the result does not change', async () => {
                    const results = await calculateRepeatedly([6000, 5000], 10000, 6);

                    for (const result of results) {
                        expect(result).toEqual({ subTotal: 8000, discounted: [true, false] });
                    }
                });

                it('both lines are discounted and the result does not change', async () => {
                    const results = await calculateRepeatedly([5000, 6000], 8500, 6);

                    for (const result of results) {
                        expect(result).toEqual({ subTotal: 5500, discounted: [true, true] });
                    }
                });

                it('a minimum which is never reached applies no discount on any pass', async () => {
                    const results = await calculateRepeatedly([6000, 5000], 20000, 3);

                    for (const result of results) {
                        expect(result).toEqual({ subTotal: 11000, discounted: [false, false] });
                    }
                });

                it('a minimum which stays satisfied discounts every line on every pass', async () => {
                    const results = await calculateRepeatedly([6000, 5000], 1000, 3);

                    for (const result of results) {
                        expect(result).toEqual({ subTotal: 5500, discounted: [true, true] });
                    }
                });
            });

            // https://github.com/vendurehq/vendure/issues/5127 (continuation of #3098)
            describe('quantity reduced below orderPlacedQuantity after recalculation (#5127)', () => {
                const promotion = new Promotion({
                    id: 1,
                    name: '40% off each item',
                    conditions: [{ code: alwaysTrueCondition.code, args: [] }],
                    promotionConditions: [alwaysTrueCondition],
                    actions: [
                        {
                            code: percentageItemAction.code,
                            args: [{ name: 'discount', value: '40' }],
                        },
                    ],
                    promotionActions: [percentageItemAction],
                });

                it('keeps the 40% discount after a modifyOrder-style recalculation at a reduced quantity', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: true });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 2975,
                                taxCategory: taxCategoryZero,
                                quantity: 20,
                            },
                        ],
                    });
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion], [order.lines[0]]);

                    // simulate order placement: the line's orderPlacedQuantity is fixed at 20
                    order.lines[0].orderPlacedQuantity = 20;
                    // listPrice 2975 * 20 = 59500, 60% of that (i.e. after a 40% discount) is 35700
                    expect(order.lines[0].proratedLinePriceWithTax).toBe(35700);

                    // Simulate `modifyOrder` reducing the quantity from 20 to 2 - the same
                    // `OrderCalculator.applyPriceAdjustments()` call that a real `modifyOrder`
                    // mutation makes, which clears and freshly recomputes `adjustments` against the
                    // new, already-reduced quantity.
                    order.lines[0].quantity = 2;
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion], [order.lines[0]]);

                    expect(order.lines[0].quantity).toBe(2);
                    expect(order.lines[0].orderPlacedQuantity).toBe(20);
                    // listPrice 2975 * 2 = 5950, 60% of that is 3570
                    expect(order.lines[0].proratedLinePriceWithTax).toBe(3570);
                    assertOrderTotalsAddUp(order);
                });
            });
        });

        describe('Order-level discounts', () => {
            describe('single line with order fixed price action', () => {
                const promotion = new Promotion({
                    id: 1,
                    conditions: [{ code: alwaysTrueCondition.code, args: [] }],
                    promotionConditions: [alwaysTrueCondition],
                    actions: [{ code: fixedPriceOrderAction.code, args: [] }],
                    promotionActions: [fixedPriceOrderAction],
                });

                it('prices exclude tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 1230,
                                taxCategory: taxCategoryStandard,
                                quantity: 1,
                            },
                        ],
                    });
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                    expect(order.subTotal).toBe(420);
                    expect(order.totalWithTax).toBe(504);
                    assertOrderTotalsAddUp(order);
                });

                it('prices include tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: true });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 1230,
                                taxCategory: taxCategoryStandard,
                                quantity: 1,
                            },
                        ],
                    });
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                    expect(order.subTotal).toBe(350);
                    expect(order.totalWithTax).toBe(420);
                    assertOrderTotalsAddUp(order);
                });
            });

            describe('single line with order fixed discount action', () => {
                const promotion = new Promotion({
                    id: 1,
                    conditions: [{ code: alwaysTrueCondition.code, args: [] }],
                    promotionConditions: [alwaysTrueCondition],
                    actions: [{ code: fixedDiscountOrderAction.code, args: [] }],
                    promotionActions: [fixedDiscountOrderAction],
                });

                it('prices exclude tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 1230,
                                taxCategory: taxCategoryStandard,
                                quantity: 1,
                            },
                        ],
                    });
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                    expect(order.subTotal).toBe(730);
                    expect(order.totalWithTax).toBe(876);
                    assertOrderTotalsAddUp(order);
                });

                it('prices include tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: true });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 2000,
                                taxCategory: taxCategoryStandard,
                                quantity: 1,
                            },
                            {
                                listPrice: 1000,
                                taxCategory: taxCategoryReduced,
                                quantity: 2,
                            },
                        ],
                    });
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                    expect(order.totalWithTax).toBe(3500);
                    assertOrderTotalsAddUp(order);
                });
            });

            describe('condition based on order total', () => {
                const promotion = new Promotion({
                    id: 1,
                    name: 'Test Promotion 1',
                    conditions: [
                        {
                            code: orderTotalCondition.code,
                            args: [{ name: 'minimum', value: '1000' }],
                        },
                    ],
                    promotionConditions: [orderTotalCondition],
                    actions: [{ code: fixedPriceOrderAction.code, args: [] }],
                    promotionActions: [fixedPriceOrderAction],
                });

                it('prices exclude tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 500,
                                taxCategory: taxCategoryStandard,
                                quantity: 1,
                            },
                        ],
                    });
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                    expect(order.subTotal).toBe(500);
                    expect(order.subTotalWithTax).toBe(600);
                    expect(order.discounts.length).toBe(0);

                    // increase the quantity to 2, which will take the total over the minimum set by the
                    // condition.
                    order.lines[0].quantity = 2;

                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion], [order.lines[0]]);

                    expect(order.subTotalWithTax).toBe(504);
                    // Now the fixedPriceOrderAction should be in effect
                    expect(order.discounts.length).toBe(1);
                    expect(order.total).toBe(420);
                    expect(order.totalWithTax).toBe(504);
                    assertOrderTotalsAddUp(order);
                });

                it('prices include tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: true });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 500,
                                taxCategory: taxCategoryStandard,
                                quantity: 1,
                            },
                        ],
                    });
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                    expect(order.subTotal).toBe(417);
                    expect(order.subTotalWithTax).toBe(500);
                    expect(order.discounts.length).toBe(0);

                    // increase the quantity to 2, which will take the total over the minimum set by the
                    // condition.
                    order.lines[0].quantity = 2;

                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion], [order.lines[0]]);

                    expect(order.subTotalWithTax).toBe(420);
                    // Now the fixedPriceOrderAction should be in effect
                    expect(order.discounts.length).toBe(1);
                    expect(order.total).toBe(350);
                    expect(order.totalWithTax).toBe(420);
                    assertOrderTotalsAddUp(order);
                });
            });

            describe('percentage order discount', () => {
                const promotion = new Promotion({
                    id: 1,
                    name: '50% off order',
                    conditions: [{ code: alwaysTrueCondition.code, args: [] }],
                    promotionConditions: [alwaysTrueCondition],
                    actions: [
                        {
                            code: percentageOrderAction.code,
                            args: [{ name: 'discount', value: '50' }],
                        },
                    ],
                    promotionActions: [percentageOrderAction],
                });

                it('prices exclude tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 100,
                                taxCategory: taxCategoryStandard,
                                quantity: 1,
                            },
                        ],
                    });
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                    expect(order.subTotal).toBe(50);
                    expect(order.discounts.length).toBe(1);
                    expect(order.discounts[0].description).toBe('50% off order');
                    expect(order.totalWithTax).toBe(60);
                    assertOrderTotalsAddUp(order);
                });

                it('prices include tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: true });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 100,
                                taxCategory: taxCategoryStandard,
                                quantity: 1,
                            },
                        ],
                    });
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                    expect(order.subTotal).toBe(42);
                    expect(order.discounts.length).toBe(1);
                    expect(order.discounts[0].description).toBe('50% off order');
                    expect(order.totalWithTax).toBe(50);
                    assertOrderTotalsAddUp(order);
                });

                it('prices include tax at 0%', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: true });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 100,
                                taxCategory: taxCategoryZero,
                                quantity: 1,
                            },
                        ],
                    });
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                    expect(order.subTotal).toBe(50);
                    expect(order.discounts.length).toBe(1);
                    expect(order.discounts[0].description).toBe('50% off order');
                    expect(order.totalWithTax).toBe(50);
                    assertOrderTotalsAddUp(order);
                });
            });

            it('correct proration', async () => {
                const promotion = new Promotion({
                    id: 1,
                    name: '$5 off order',
                    conditions: [{ code: alwaysTrueCondition.code, args: [] }],
                    promotionConditions: [alwaysTrueCondition],
                    actions: [
                        {
                            code: fixedDiscountOrderAction.code,
                            args: [],
                        },
                    ],
                    promotionActions: [fixedDiscountOrderAction],
                });

                const ctx = createRequestContext({ pricesIncludeTax: true });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 500,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        },
                        {
                            listPrice: 500,
                            taxCategory: taxCategoryZero,
                            quantity: 1,
                        },
                    ],
                });
                await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                expect(order.subTotalWithTax).toBe(500);
                expect(order.discounts.length).toBe(1);
                expect(order.discounts[0].description).toBe('$5 off order');
                expect(order.lines[0].proratedLinePriceWithTax).toBe(250);
                expect(order.lines[1].proratedLinePriceWithTax).toBe(250);
                expect(order.totalWithTax).toBe(500);
                assertOrderTotalsAddUp(order);
            });
        });

        describe('OrderLineDiscountDistributionStrategy', () => {
            // A custom strategy that weights lines by their originally-placed quantity, so that a
            // cancelled/refunded line keeps a non-zero weight and the surviving lines' shares stay
            // stable. See issue #4811 / the §6 recipe.
            class TestPlacedQuantityDistributionStrategy implements OrderLineDiscountDistributionStrategy {
                getWeight(ctx: RequestContext, line: OrderLine, order: Order): number {
                    const qty = line.orderPlacedQuantity > 0 ? line.orderPlacedQuantity : line.quantity;
                    return line.unitPriceWithTax * qty;
                }
            }

            const fiveOffOrder = new Promotion({
                id: 1,
                name: '$5 off order',
                conditions: [{ code: alwaysTrueCondition.code, args: [] }],
                promotionConditions: [alwaysTrueCondition],
                actions: [{ code: fixedDiscountOrderAction.code, args: [] }],
                promotionActions: [fixedDiscountOrderAction],
            });

            afterEach(() => {
                // restore the default so the rest of the suite is unaffected by the custom strategy
                mockConfigService.orderOptions.orderLineDiscountDistributionStrategy =
                    new DefaultOrderLineDiscountDistributionStrategy();
            });

            it('default strategy redistributes a cancelled line share onto survivors (unchanged behaviour)', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: true });
                const order = createOrder({
                    ctx,
                    lines: [
                        { listPrice: 1000, taxCategory: taxCategoryZero, quantity: 1 },
                        { listPrice: 600, taxCategory: taxCategoryZero, quantity: 1 },
                        { listPrice: 400, taxCategory: taxCategoryZero, quantity: 1 },
                    ],
                });
                // simulate order placement: each line was placed at its current quantity
                order.lines.forEach(line => (line.orderPlacedQuantity = line.quantity));

                await orderCalculator.applyPriceAdjustments(ctx, order, [fiveOffOrder]);

                // baseline: the $5 order discount is distributed proportionally to line price
                expect(order.lines[0].proratedLinePriceWithTax).toBe(750);
                expect(order.lines[1].proratedLinePriceWithTax).toBe(450);
                expect(order.lines[2].proratedLinePriceWithTax).toBe(300);

                // cancel the third line
                order.lines[2].quantity = 0;
                await orderCalculator.applyPriceAdjustments(ctx, order, [fiveOffOrder]);

                // today's behaviour: the cancelled line gets weight 0, so its share is redistributed
                // across the survivors and their prorated prices drop below the placement baseline.
                expect(order.lines[2].proratedLinePriceWithTax).toBe(0);
                expect(order.lines[0].proratedLinePriceWithTax).toBe(688);
                expect(order.lines[1].proratedLinePriceWithTax).toBe(412);
                assertOrderTotalsAddUp(order);
            });

            it('custom strategy keeps surviving lines shares stable across a cancellation', async () => {
                mockConfigService.orderOptions.orderLineDiscountDistributionStrategy =
                    new TestPlacedQuantityDistributionStrategy();

                const ctx = createRequestContext({ pricesIncludeTax: true });
                const order = createOrder({
                    ctx,
                    lines: [
                        { listPrice: 1000, taxCategory: taxCategoryZero, quantity: 1 },
                        { listPrice: 600, taxCategory: taxCategoryZero, quantity: 1 },
                        { listPrice: 400, taxCategory: taxCategoryZero, quantity: 1 },
                    ],
                });
                // simulate order placement: each line was placed at its current quantity
                order.lines.forEach(line => (line.orderPlacedQuantity = line.quantity));

                await orderCalculator.applyPriceAdjustments(ctx, order, [fiveOffOrder]);

                const baseline = order.lines.map(l => l.proratedLinePriceWithTax);
                expect(baseline).toEqual([750, 450, 300]);

                // cancel the third line; its placed quantity is retained
                order.lines[2].quantity = 0;
                await orderCalculator.applyPriceAdjustments(ctx, order, [fiveOffOrder]);

                // the surviving lines keep exactly their placement-time prorated prices; only the
                // cancelled line's share is reclaimed (it contributes 0 to the live order).
                expect(order.lines[0].proratedLinePriceWithTax).toBe(baseline[0]);
                expect(order.lines[1].proratedLinePriceWithTax).toBe(baseline[1]);
                expect(order.lines[2].proratedLinePriceWithTax).toBe(0);
                assertOrderTotalsAddUp(order);
            });
        });

        describe('Shipping-level discounts', () => {
            describe('free_shipping', () => {
                const couponCode = 'FREE_SHIPPING';
                const promotion = new Promotion({
                    id: 1,
                    name: 'Free shipping',
                    couponCode,
                    conditions: [],
                    promotionConditions: [],
                    actions: [
                        {
                            code: freeShippingAction.code,
                            args: [],
                        },
                    ],
                    promotionActions: [freeShippingAction],
                });

                it('prices exclude tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 100,
                                taxCategory: taxCategoryStandard,
                                quantity: 1,
                            },
                        ],
                    });
                    order.shippingLines = [
                        new ShippingLine({
                            shippingMethodId: mockShippingMethodId,
                            adjustments: [],
                        }),
                    ];
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                    expect(order.subTotal).toBe(100);
                    expect(order.discounts.length).toBe(0);
                    expect(order.total).toBe(order.subTotal + 500);
                    assertOrderTotalsAddUp(order);

                    order.couponCodes = [couponCode];
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                    expect(order.subTotal).toBe(100);
                    expect(order.discounts.length).toBe(1);
                    expect(order.discounts[0].description).toBe('Free shipping');
                    expect(order.shipping).toBe(0);
                    expect(order.shippingWithTax).toBe(0);
                    expect(order.total).toBe(order.subTotal);
                    assertOrderTotalsAddUp(order);
                });

                it('prices include tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: true });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 100,
                                taxCategory: taxCategoryStandard,
                                quantity: 1,
                            },
                        ],
                    });
                    order.shippingLines = [
                        new ShippingLine({
                            shippingMethodId: mockShippingMethodId,
                            adjustments: [],
                        }),
                    ];
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                    expect(order.subTotal).toBe(83);
                    expect(order.discounts.length).toBe(0);
                    expect(order.total).toBe(order.subTotal + 417);
                    assertOrderTotalsAddUp(order);

                    order.couponCodes = [couponCode];
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                    expect(order.subTotal).toBe(83);
                    expect(order.discounts.length).toBe(1);
                    expect(order.discounts[0].description).toBe('Free shipping');
                    expect(order.shipping).toBe(0);
                    expect(order.shippingWithTax).toBe(0);
                    expect(order.total).toBe(order.subTotal);
                    assertOrderTotalsAddUp(order);
                });

                function createDiscountedOrder() {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 100,
                                taxCategory: taxCategoryStandard,
                                quantity: 1,
                            },
                        ],
                    });
                    order.couponCodes = [couponCode];
                    order.shippingLines = [
                        new ShippingLine({
                            shippingMethodId: mockShippingMethodId,
                            adjustments: [],
                        }),
                    ];
                    return { ctx, order };
                }

                it('keeps existing adjustments when shipping is not recalculated', async () => {
                    const { ctx, order } = createDiscountedOrder();
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);
                    expect(order.shipping).toBe(0);

                    // The Promotion is no longer active, but the caller asked for the existing
                    // ShippingLines to be left alone, so the discount stands.
                    await orderCalculator.applyPriceAdjustments(ctx, order, [], [], {
                        recalculateShipping: false,
                    });

                    expect(order.shippingLines[0].adjustments.length).toBe(1);
                    expect(order.shipping).toBe(0);
                });

                it('revalidates adjustments when recalculateShippingPromotions is set', async () => {
                    const { ctx, order } = createDiscountedOrder();
                    await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);
                    expect(order.shipping).toBe(0);

                    await orderCalculator.applyPriceAdjustments(ctx, order, [], [], {
                        recalculateShipping: false,
                        recalculateShippingPromotions: true,
                    });

                    expect(order.shippingLines[0].adjustments.length).toBe(0);
                    expect(order.shipping).toBe(500);
                });
            });
        });

        describe('interaction amongst promotion actions', () => {
            const orderQuantityCondition = new PromotionCondition({
                args: { minimum: { type: 'int' } },
                code: 'order_quantity_condition',
                description: [
                    {
                        languageCode: LanguageCode.en,
                        value: 'Passes if any order line has at least the minimum quantity',
                    },
                ],
                check(ctx, _order, args) {
                    for (const line of _order.lines) {
                        if (args.minimum <= line.quantity) {
                            return true;
                        }
                    }
                    return false;
                },
            });

            const buy3Get50pcOffOrder = new Promotion({
                id: 1,
                name: 'Buy 3 Get 50% off order',
                conditions: [
                    {
                        code: orderQuantityCondition.code,
                        args: [{ name: 'minimum', value: '3' }],
                    },
                ],
                promotionConditions: [orderQuantityCondition],
                actions: [
                    {
                        code: percentageOrderAction.code,
                        args: [{ name: 'discount', value: '50' }],
                    },
                ],
                promotionActions: [percentageOrderAction],
            });

            const spend1000Get10pcOffOrder = new Promotion({
                id: 2,
                name: 'Spend $10 Get 10% off order',
                conditions: [
                    {
                        code: orderTotalCondition.code,
                        args: [{ name: 'minimum', value: '1000' }],
                    },
                ],
                promotionConditions: [orderTotalCondition],
                actions: [
                    {
                        code: percentageOrderAction.code,
                        args: [{ name: 'discount', value: '10' }],
                    },
                ],
                promotionActions: [percentageOrderAction],
            });

            it('two order-level percentage discounts, one invalidates the other', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 500,
                            taxCategory: taxCategoryStandard,
                            quantity: 2,
                        },
                    ],
                });

                // initially the order is $100, so the second promotion applies
                await orderCalculator.applyPriceAdjustments(ctx, order, [
                    buy3Get50pcOffOrder,
                    spend1000Get10pcOffOrder,
                ]);

                expect(order.subTotal).toBe(900);
                expect(order.discounts.length).toBe(1);
                expect(order.discounts[0].description).toBe(spend1000Get10pcOffOrder.name);
                expect(order.totalWithTax).toBe(1080);
                assertOrderTotalsAddUp(order);

                // increase the quantity to 3, which will trigger the first promotion and thus
                // bring the order total below the threshold for the second promotion.
                order.lines[0].quantity = 3;

                await orderCalculator.applyPriceAdjustments(
                    ctx,
                    order,
                    [buy3Get50pcOffOrder, spend1000Get10pcOffOrder],
                    [order.lines[0]],
                );

                expect(order.discounts.length).toBe(1);
                expect(order.subTotal).toBe(750);
                expect(order.discounts[0].description).toBe(buy3Get50pcOffOrder.name);
                expect(order.totalWithTax).toBe(900);
                assertOrderTotalsAddUp(order);
            });

            describe('two order-level percentage discounts at the same time', () => {
                it('prices exclude tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 800,
                                taxCategory: taxCategoryStandard,
                                quantity: 2,
                            },
                        ],
                    });

                    // initially the order is over $10, so the second promotion applies
                    await orderCalculator.applyPriceAdjustments(ctx, order, [
                        buy3Get50pcOffOrder,
                        spend1000Get10pcOffOrder,
                    ]);

                    expect(order.subTotal).toBe(1440);
                    expect(order.discounts.length).toBe(1);
                    expect(order.discounts[0].description).toBe(spend1000Get10pcOffOrder.name);
                    expect(order.totalWithTax).toBe(1728);
                    assertOrderTotalsAddUp(order);

                    // increase the quantity to 3, which will trigger both promotions
                    order.lines[0].quantity = 3;

                    await orderCalculator.applyPriceAdjustments(
                        ctx,
                        order,
                        [buy3Get50pcOffOrder, spend1000Get10pcOffOrder],
                        [order.lines[0]],
                    );

                    expect(order.subTotal).toBe(1080);
                    expect(order.discounts.length).toBe(2);
                    expect(order.totalWithTax).toBe(1296);
                    assertOrderTotalsAddUp(order);
                });

                it('prices include tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: true });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 800,
                                taxCategory: taxCategoryStandard,
                                quantity: 3,
                            },
                        ],
                    });

                    await orderCalculator.applyPriceAdjustments(
                        ctx,
                        order,
                        [buy3Get50pcOffOrder, spend1000Get10pcOffOrder],
                        [order.lines[0]],
                    );

                    expect(order.subTotal).toBe(900);
                    expect(order.discounts.length).toBe(2);
                    expect(order.totalWithTax).toBe(1080);
                    assertOrderTotalsAddUp(order);
                });
            });

            describe('item-level & order-level percentage discounts', () => {
                const orderPromo = new Promotion({
                    id: 1,
                    name: '10% off order',
                    couponCode: 'ORDER10',
                    conditions: [],
                    promotionConditions: [],
                    actions: [
                        {
                            code: percentageOrderAction.code,
                            args: [{ name: 'discount', value: '10' }],
                        },
                    ],
                    promotionActions: [percentageOrderAction],
                });

                const itemPromo = new Promotion({
                    id: 2,
                    name: '10% off item',
                    couponCode: 'ITEM10',
                    conditions: [],
                    promotionConditions: [],
                    actions: [
                        {
                            code: percentageItemAction.code,
                            args: [{ name: 'discount', value: '10' }],
                        },
                    ],
                    promotionActions: [percentageItemAction],
                });

                it('prices exclude tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 155880,
                                taxCategory: taxCategoryStandard,
                                quantity: 1,
                            },
                        ],
                    });
                    await orderCalculator.applyPriceAdjustments(ctx, order, [orderPromo, itemPromo]);

                    // Apply the item-level discount
                    order.couponCodes.push('ITEM10');
                    await orderCalculator.applyPriceAdjustments(ctx, order, [orderPromo, itemPromo]);
                    expect(order.subTotal).toBe(140292);
                    expect(order.subTotalWithTax).toBe(168350);
                    assertOrderTotalsAddUp(order);

                    // Apply the order-level discount
                    order.couponCodes.push('ORDER10');
                    await orderCalculator.applyPriceAdjustments(ctx, order, [orderPromo, itemPromo]);
                    expect(order.subTotal).toBe(126263);
                    expect(order.subTotalWithTax).toBe(151516);
                    assertOrderTotalsAddUp(order);
                });

                it('prices include tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: true });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 155880,
                                taxCategory: taxCategoryStandard,
                                quantity: 1,
                            },
                        ],
                    });
                    await orderCalculator.applyPriceAdjustments(ctx, order, [orderPromo, itemPromo]);

                    // Apply the item-level discount
                    order.couponCodes.push('ITEM10');
                    await orderCalculator.applyPriceAdjustments(ctx, order, [orderPromo, itemPromo]);
                    expect(order.subTotal).toBe(116910);
                    expect(order.subTotalWithTax).toBe(140292);
                    assertOrderTotalsAddUp(order);

                    // Apply the order-level discount
                    order.couponCodes.push('ORDER10');
                    await orderCalculator.applyPriceAdjustments(ctx, order, [orderPromo, itemPromo]);
                    expect(order.subTotal).toBe(105219);
                    expect(order.subTotalWithTax).toBe(126263);
                    assertOrderTotalsAddUp(order);
                });
            });

            // This is the "final boss" of the tests :D
            describe('item-level & order-level mixed discounts with multiple tax rates', () => {
                const fifteenPcOff$10ItemsAction = new PromotionItemAction({
                    code: 'percentage_item_action',
                    description: [{ languageCode: LanguageCode.en, value: '' }],
                    args: { discount: { type: 'int' } },
                    async execute(ctx, orderLine, args) {
                        if (orderLine.listPrice === 1000) {
                            const unitPrice = ctx.channel.pricesIncludeTax
                                ? orderLine.unitPriceWithTax
                                : orderLine.unitPrice;
                            return -unitPrice * (15 / 100);
                        }
                        return 0;
                    },
                });

                const $5OffOrderPromo = new Promotion({
                    id: 2,
                    name: '$5 off order',
                    couponCode: 'PROMO1',
                    conditions: [],
                    promotionConditions: [],
                    actions: [
                        {
                            code: fixedDiscountOrderAction.code,
                            args: [],
                        },
                    ],
                    promotionActions: [fixedDiscountOrderAction],
                });

                const fifteenPcOff$10Items = new Promotion({
                    id: 3,
                    name: '15% off item',
                    couponCode: 'PROMO2',
                    conditions: [],
                    promotionConditions: [],
                    actions: [
                        {
                            code: fifteenPcOff$10ItemsAction.code,
                            args: [],
                        },
                    ],
                    promotionActions: [fifteenPcOff$10ItemsAction],
                });

                it('prices exclude tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 1000,
                                taxCategory: taxCategoryStandard,
                                quantity: 2,
                            },
                            {
                                listPrice: 3499,
                                taxCategory: taxCategoryReduced,
                                quantity: 1,
                            },
                            {
                                listPrice: 255,
                                taxCategory: taxCategoryReduced,
                                quantity: 4,
                            },
                        ],
                    });
                    order.couponCodes.push('PROMO1', 'PROMO2');
                    await orderCalculator.applyPriceAdjustments(ctx, order, [
                        fifteenPcOff$10Items,
                        $5OffOrderPromo,
                    ]);

                    expect(order.subTotal).toBe(5719);
                    expect(order.subTotalWithTax).toBe(6446);
                    assertOrderTotalsAddUp(order);
                });

                it('prices include tax', async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: true });
                    const order = createOrder({
                        ctx,
                        lines: [
                            {
                                listPrice: 1000,
                                taxCategory: taxCategoryStandard,
                                quantity: 2,
                            },
                            {
                                listPrice: 3499,
                                taxCategory: taxCategoryReduced,
                                quantity: 1,
                            },
                            {
                                listPrice: 255,
                                taxCategory: taxCategoryReduced,
                                quantity: 4,
                            },
                        ],
                    });
                    order.couponCodes.push('PROMO1', 'PROMO2');
                    await orderCalculator.applyPriceAdjustments(ctx, order, [
                        fifteenPcOff$10Items,
                        $5OffOrderPromo,
                    ]);
                    // console.table([
                    //     {
                    //         unitPrice: order.lines[0].unitPrice,
                    //         linePrice: order.lines[0].linePrice,
                    //         linePriceWithTax: order.lines[0].linePriceWithTax,
                    //         discountedLinePrice: order.lines[0].discountedLinePrice,
                    //         discountedLinePriceWithTax: order.lines[0].discountedLinePriceWithTax,
                    //         proratedUnitPriceWithTax: order.lines[0].proratedUnitPriceWithTax,
                    //         proratedLinePriceWithTax: order.lines[0].proratedLinePriceWithTax,
                    //     },
                    //     {
                    //         unitPrice: order.lines[1].unitPrice,
                    //         linePrice: order.lines[1].linePrice,
                    //         linePriceWithTax: order.lines[1].linePriceWithTax,
                    //         discountedLinePrice: order.lines[1].discountedLinePrice,
                    //         discountedLinePriceWithTax: order.lines[1].discountedLinePriceWithTax,
                    //         proratedUnitPriceWithTax: order.lines[1].proratedUnitPriceWithTax,
                    //         proratedLinePriceWithTax: order.lines[1].proratedLinePriceWithTax,
                    //     },
                    //     {
                    //         unitPrice: order.lines[2].unitPrice,
                    //         linePrice: order.lines[2].linePrice,
                    //         linePriceWithTax: order.lines[2].linePriceWithTax,
                    //         discountedLinePrice: order.lines[2].discountedLinePrice,
                    //         discountedLinePriceWithTax: order.lines[2].discountedLinePriceWithTax,
                    //         proratedUnitPriceWithTax: order.lines[2].proratedUnitPriceWithTax,
                    //         proratedLinePriceWithTax: order.lines[2].proratedLinePriceWithTax,
                    //     },
                    // ]);

                    // Note: This combination produces slight discrepancies when using the rounding method
                    // of the DefaultMoneyStrategy - i.e. "round then multiply". When using a strategy
                    // of "multiply then round", we would expect the following:
                    // ```
                    // expect(order.subTotal).toBe(5082);
                    // expect(order.subTotalWithTax).toBe(5719);
                    // assertOrderTotalsAddUp(order);
                    // ```
                    // However, there is always a tradeoff when using integer precision with compounding
                    // fractional multiplication.
                    expect(order.subTotal).toBe(5081);
                    expect(order.subTotalWithTax).toBe(5719);
                });
            });

            it(`clear previous promotion state before testing`, async () => {
                const noLineDiscountsCondition = new PromotionCondition({
                    args: {},
                    code: 'no_other_discounts_condition',
                    description: [{ languageCode: LanguageCode.en, value: '' }],
                    check(_ctx, _order) {
                        const linesToDiscount = _order.lines
                            .filter(line => !line.adjustments.length)
                            .map(line => line.id);
                        return linesToDiscount.length ? { lines: linesToDiscount } : false;
                    },
                });
                const discountMatchedLinesAction = new PromotionItemAction({
                    code: 'discount_matched_lines_action',
                    conditions: [noLineDiscountsCondition],
                    description: [{ languageCode: LanguageCode.en, value: '' }],
                    args: { discount: { type: 'int' } },
                    execute(_ctx, orderLine, args, state) {
                        if (state.no_other_discounts_condition.lines.includes(orderLine.id)) {
                            return -args.discount;
                        }
                        return 0;
                    },
                });

                const discountAllUndiscountedItems = new Promotion({
                    id: 1,
                    name: 'Discount all undiscounted items',
                    conditions: [
                        {
                            code: noLineDiscountsCondition.code,
                            args: [],
                        },
                    ],
                    promotionConditions: [noLineDiscountsCondition],
                    actions: [
                        {
                            code: discountMatchedLinesAction.code,
                            args: [{ name: 'discount', value: '50' }],
                        },
                    ],
                    promotionActions: [discountMatchedLinesAction],
                });

                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 500,
                            taxCategory: taxCategoryStandard,
                            quantity: 2,
                        },
                    ],
                });

                await orderCalculator.applyPriceAdjustments(ctx, order, [discountAllUndiscountedItems]);
                // everything gets discounted by 50
                expect(order.subTotal).toBe(900);
                // should still be discounted after changing quantity
                order.lines[0].quantity = 3;
                await orderCalculator.applyPriceAdjustments(ctx, order, [discountAllUndiscountedItems]);
                expect(order.subTotal).toBe(1350);
            });
        });

        describe('freezePromotions', () => {
            describe('capShippingDiscounts()', () => {
                function promotionAdjustment(source: string, amount: number) {
                    return {
                        adjustmentSource: source,
                        type: AdjustmentType.PROMOTION,
                        description: source,
                        amount,
                        data: {},
                    };
                }

                it('scales several discounts down to the shipping price, and leaves other adjustments', () => {
                    const shippingLine = new ShippingLine({
                        listPrice: 500,
                        listPriceIncludesTax: false,
                        taxLines: [],
                        adjustments: [
                            promotionAdjustment('PROMOTION:1', -300),
                            {
                                adjustmentSource: 'CANCEL_ORDER',
                                type: AdjustmentType.OTHER,
                                description: 'other',
                                amount: -10,
                                data: {},
                            },
                            promotionAdjustment('PROMOTION:2', -400),
                        ],
                    });
                    const order = new Order({ shippingLines: [shippingLine] });

                    capShippingDiscounts(order);

                    // 300 and 400 scaled by 500/700; the last takes the rounding remainder
                    expect(shippingLine.adjustments.map(a => a.amount)).toEqual([-214, -10, -286]);
                });

                it('leaves a discount within the shipping price untouched', () => {
                    const shippingLine = new ShippingLine({
                        listPrice: 500,
                        listPriceIncludesTax: false,
                        taxLines: [],
                        adjustments: [promotionAdjustment('PROMOTION:1', -500)],
                    });
                    const order = new Order({ shippingLines: [shippingLine] });

                    capShippingDiscounts(order);

                    expect(shippingLine.adjustments.map(a => a.amount)).toEqual([-500]);
                });
            });

            let conditionPasses = true;
            const toggleableCondition = new PromotionCondition({
                args: {},
                code: 'toggleable_condition',
                description: [{ languageCode: LanguageCode.en, value: '' }],
                check() {
                    return conditionPasses;
                },
            });
            const tenPercentOffOrder = new Promotion({
                id: 1,
                name: '10% off order',
                conditions: [{ code: toggleableCondition.code, args: [] }],
                promotionConditions: [toggleableCondition],
                actions: [
                    {
                        code: percentageOrderAction.code,
                        args: [{ name: 'discount', value: '10' }],
                    },
                ],
                promotionActions: [percentageOrderAction],
            });

            function createDiscountedOrder(ctx: RequestContext) {
                return createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 1000,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        },
                    ],
                });
            }

            afterEach(() => {
                conditionPasses = true;
            });

            it('re-tests the conditions by default', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createDiscountedOrder(ctx);
                await orderCalculator.applyPriceAdjustments(ctx, order, [tenPercentOffOrder]);

                expect(order.subTotal).toBe(900);

                conditionPasses = false;
                await orderCalculator.applyPriceAdjustments(ctx, order, [tenPercentOffOrder]);

                expect(order.subTotal).toBe(1000);
                expect(order.discounts.length).toBe(0);
                expect(order.promotions.length).toBe(0);
            });

            it('preserves the discount when a condition no longer passes', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createDiscountedOrder(ctx);
                await orderCalculator.applyPriceAdjustments(ctx, order, [tenPercentOffOrder]);

                expect(order.subTotal).toBe(900);

                conditionPasses = false;
                await orderCalculator.applyPriceAdjustments(ctx, order, [tenPercentOffOrder], [], {
                    freezePromotions: true,
                });

                expect(order.subTotal).toBe(900);
                expect(order.discounts.length).toBe(1);
                expect(order.discounts[0].description).toBe('10% off order');
                expect(order.promotions.map(p => p.id)).toEqual([tenPercentOffOrder.id]);
                assertOrderTotalsAddUp(order);
            });

            it('preserves the discount of a Promotion which is no longer passed in', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createDiscountedOrder(ctx);
                await orderCalculator.applyPriceAdjustments(ctx, order, [tenPercentOffOrder]);

                expect(order.subTotal).toBe(900);

                // A disabled Promotion is not returned by getActivePromotionsInChannel(), so it
                // never reaches the OrderCalculator at all.
                await orderCalculator.applyPriceAdjustments(ctx, order, [], [], {
                    freezePromotions: true,
                });

                expect(order.subTotal).toBe(900);
                expect(order.discounts.length).toBe(1);
                expect(order.promotions.map(p => p.id)).toEqual([tenPercentOffOrder.id]);
                assertOrderTotalsAddUp(order);
            });

            it('preserves a ShippingLine adjustment', async () => {
                const couponCode = 'FREE_SHIPPING';
                const freeShipping = new Promotion({
                    id: 2,
                    name: 'Free shipping',
                    couponCode,
                    conditions: [],
                    promotionConditions: [],
                    actions: [{ code: freeShippingAction.code, args: [] }],
                    promotionActions: [freeShippingAction],
                });
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createDiscountedOrder(ctx);
                order.couponCodes = [couponCode];
                order.shippingLines = [
                    new ShippingLine({
                        shippingMethodId: mockShippingMethodId,
                        adjustments: [],
                    }),
                ];
                await orderCalculator.applyPriceAdjustments(ctx, order, [freeShipping]);

                expect(order.shipping).toBe(0);

                order.couponCodes = [];
                await orderCalculator.applyPriceAdjustments(ctx, order, [freeShipping], [], {
                    freezePromotions: true,
                });

                expect(order.shipping).toBe(0);
                expect(order.shippingLines[0].adjustments.length).toBe(1);
                assertOrderTotalsAddUp(order);
            });

            it('still applies taxes and updated line prices', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createDiscountedOrder(ctx);
                await orderCalculator.applyPriceAdjustments(ctx, order, [tenPercentOffOrder]);

                expect(order.subTotalWithTax).toBe(1080);

                conditionPasses = false;
                order.lines[0].listPrice = 2000;
                await orderCalculator.applyPriceAdjustments(ctx, order, [tenPercentOffOrder], order.lines, {
                    freezePromotions: true,
                });

                // The frozen discount of 100 is applied to the new list price, and the tax
                // is re-calculated from the discounted price.
                expect(order.subTotal).toBe(1900);
                expect(order.subTotalWithTax).toBe(2280);
                assertOrderTotalsAddUp(order);
            });
        });

        describe('promotions which apply no discount', () => {
            // Models the common "facet exclusions" setup: the conditions pass for the whole Order,
            // but the action discounts only some of the items.
            const discountExpensiveItemsAction = new PromotionItemAction({
                code: 'discount_expensive_items_action',
                description: [{ languageCode: LanguageCode.en, value: '' }],
                args: {},
                execute(ctx, orderLine) {
                    return 1000 <= orderLine.unitPrice ? -100 : 0;
                },
            });

            const neverDiscountAction = new PromotionItemAction({
                code: 'never_discount_action',
                description: [{ languageCode: LanguageCode.en, value: '' }],
                args: {},
                execute() {
                    return 0;
                },
            });

            const sideEffectAction = new PromotionItemAction({
                code: 'side_effect_action',
                description: [{ languageCode: LanguageCode.en, value: '' }],
                args: {},
                execute() {
                    return 0;
                },
                // The benefit of this action is delivered by the side effect, not by a discount.
                onActivate: () => undefined,
            });

            const sideEffectOrderAction = new PromotionOrderAction({
                code: 'side_effect_order_action',
                description: [{ languageCode: LanguageCode.en, value: '' }],
                args: {},
                execute() {
                    return 0;
                },
                onActivate: () => undefined,
            });

            function createPromotion(action: PromotionAction<any>, id = 1) {
                return new Promotion({
                    id,
                    name: `Test promotion ${id}`,
                    conditions: [{ code: alwaysTrueCondition.code, args: [] }],
                    promotionConditions: [alwaysTrueCondition],
                    actions: [{ code: action.code, args: [] }],
                    promotionActions: [action],
                });
            }

            it('is not added to the Order', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 100,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        },
                    ],
                });

                await orderCalculator.applyPriceAdjustments(ctx, order, [
                    createPromotion(discountExpensiveItemsAction),
                ]);

                expect(order.discounts.length).toBe(0);
                expect(order.promotions).toEqual([]);
            });

            it('is added to the Order when it discounts at least one line', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 100,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        },
                        {
                            listPrice: 2000,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        },
                    ],
                });

                await orderCalculator.applyPriceAdjustments(ctx, order, [
                    createPromotion(discountExpensiveItemsAction),
                ]);

                expect(order.discounts.length).toBe(1);
                expect(order.promotions.map(p => p.id)).toEqual([1]);
            });

            it('is removed without removing the other Promotions on the Order', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 2000,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        },
                    ],
                });

                await orderCalculator.applyPriceAdjustments(ctx, order, [
                    createPromotion(discountExpensiveItemsAction, 1),
                    createPromotion(neverDiscountAction, 2),
                ]);

                expect(order.discounts.length).toBe(1);
                expect(order.promotions.map(p => p.id)).toEqual([1]);
            });

            it('is removed from the Order once it no longer discounts anything', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const promotion = createPromotion(discountExpensiveItemsAction);
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 2000,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        },
                    ],
                });

                await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);
                expect(order.promotions.map(p => p.id)).toEqual([1]);

                order.lines[0].listPrice = 100;
                await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                expect(order.discounts.length).toBe(0);
                expect(order.promotions).toEqual([]);
            });

            it('is added to the Order when it only discounts shipping', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const promotion = new Promotion({
                    id: 2,
                    name: 'Free shipping',
                    conditions: [{ code: alwaysTrueCondition.code, args: [] }],
                    promotionConditions: [alwaysTrueCondition],
                    actions: [{ code: freeShippingAction.code, args: [] }],
                    promotionActions: [freeShippingAction],
                });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 100,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        },
                    ],
                });
                order.shippingLines = [
                    new ShippingLine({
                        shippingMethodId: mockShippingMethodId,
                        adjustments: [],
                    }),
                ];

                await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

                expect(order.shipping).toBe(0);
                expect(order.promotions.map(p => p.id)).toEqual([2]);
            });

            it('is added to the Order when its action has a side effect', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 100,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        },
                    ],
                });

                await orderCalculator.applyPriceAdjustments(ctx, order, [createPromotion(sideEffectAction)]);

                expect(order.discounts.length).toBe(0);
                expect(order.promotions.map(p => p.id)).toEqual([1]);
            });

            it('is added to the Order when its Order-level action has a side effect', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 100,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        },
                    ],
                });

                await orderCalculator.applyPriceAdjustments(ctx, order, [
                    createPromotion(sideEffectOrderAction),
                ]);

                expect(order.discounts.length).toBe(0);
                expect(order.promotions.map(p => p.id)).toEqual([1]);
            });
        });
    });

    describe('surcharges', () => {
        describe('positive surcharge without tax', () => {
            it('prices exclude tax', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 1000,
                            taxCategory: taxCategoryStandard,
                            quantity: 2,
                        },
                        {
                            listPrice: 3499,
                            taxCategory: taxCategoryReduced,
                            quantity: 1,
                        },
                    ],
                });
                order.surcharges = [
                    new Surcharge({
                        description: 'payment surcharge',
                        listPrice: 240,
                        listPriceIncludesTax: false,
                        taxLines: [],
                        sku: 'PSC',
                    }),
                ];

                await orderCalculator.applyPriceAdjustments(ctx, order, []);

                expect(order.subTotal + order.surchargeTotal).toBe(5739);
                expect(order.subTotalWithTax + order.surchargeTotalWithTax).toBe(6489);
                assertOrderTotalsAddUp(order);
            });

            it('prices include tax', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: true });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 1000,
                            taxCategory: taxCategoryStandard,
                            quantity: 2,
                        },
                        {
                            listPrice: 3499,
                            taxCategory: taxCategoryReduced,
                            quantity: 1,
                        },
                    ],
                });
                order.surcharges = [
                    new Surcharge({
                        description: 'payment surcharge',
                        listPrice: 240,
                        listPriceIncludesTax: true,
                        taxLines: [],
                        sku: 'PSC',
                    }),
                ];

                await orderCalculator.applyPriceAdjustments(ctx, order, []);

                expect(order.subTotal + order.surchargeTotal).toBe(5088);
                expect(order.subTotalWithTax + order.surchargeTotalWithTax).toBe(5739);
                assertOrderTotalsAddUp(order);
            });
        });

        describe('positive surcharge with tax', () => {
            it('prices exclude tax', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 1000,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        },
                    ],
                });
                order.surcharges = [
                    new Surcharge({
                        description: 'payment surcharge',
                        listPrice: 240,
                        listPriceIncludesTax: false,
                        taxLines: [
                            {
                                description: 'standard tax',
                                taxRate: 20,
                            },
                        ],
                        sku: 'PSC',
                    }),
                ];

                await orderCalculator.applyPriceAdjustments(ctx, order, []);

                expect(order.subTotal + order.surchargeTotal).toBe(1240);
                expect(order.subTotalWithTax + order.surchargeTotalWithTax).toBe(1488);
                assertOrderTotalsAddUp(order);
            });

            it('prices include tax', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: true });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 1000,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        },
                    ],
                });
                order.surcharges = [
                    new Surcharge({
                        description: 'payment surcharge',
                        listPrice: 240,
                        listPriceIncludesTax: true,
                        taxLines: [
                            {
                                description: 'standard tax',
                                taxRate: 20,
                            },
                        ],
                        sku: 'PSC',
                    }),
                ];

                await orderCalculator.applyPriceAdjustments(ctx, order, []);

                expect(order.subTotal + order.surchargeTotal).toBe(1033);
                expect(order.subTotalWithTax + order.surchargeTotalWithTax).toBe(1240);
                assertOrderTotalsAddUp(order);
            });
        });

        describe('negative surcharge with tax', () => {
            it('prices exclude tax', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 1000,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        },
                    ],
                });
                order.surcharges = [
                    new Surcharge({
                        description: 'custom discount',
                        listPrice: -240,
                        listPriceIncludesTax: false,
                        taxLines: [
                            {
                                description: 'standard tax',
                                taxRate: 20,
                            },
                        ],
                        sku: 'PSC',
                    }),
                ];

                await orderCalculator.applyPriceAdjustments(ctx, order, []);

                expect(order.subTotal + order.surchargeTotal).toBe(760);
                expect(order.subTotalWithTax + order.surchargeTotalWithTax).toBe(912);
                assertOrderTotalsAddUp(order);
            });

            it('prices include tax', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: true });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 1000,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        },
                    ],
                });
                order.surcharges = [
                    new Surcharge({
                        description: 'custom discount',
                        listPrice: -240,
                        listPriceIncludesTax: true,
                        taxLines: [
                            {
                                description: 'standard tax',
                                taxRate: 20,
                            },
                        ],
                        sku: 'PSC',
                    }),
                ];

                await orderCalculator.applyPriceAdjustments(ctx, order, []);

                expect(order.subTotal + order.surchargeTotal).toBe(633);
                expect(order.subTotalWithTax + order.surchargeTotalWithTax).toBe(760);
                assertOrderTotalsAddUp(order);
            });

            it('prices exclude tax but surcharge includes tax', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = createOrder({
                    ctx,
                    lines: [
                        {
                            listPrice: 1000,
                            taxCategory: taxCategoryStandard,
                            quantity: 1,
                        },
                    ],
                });
                order.surcharges = [
                    new Surcharge({
                        description: 'custom discount',
                        listPrice: -240,
                        listPriceIncludesTax: true,
                        taxLines: [
                            {
                                description: 'standard tax',
                                taxRate: 20,
                            },
                        ],
                        sku: 'PSC',
                    }),
                ];

                await orderCalculator.applyPriceAdjustments(ctx, order, []);

                expect(order.subTotal + order.surchargeTotal).toBe(800);
                expect(order.subTotalWithTax + order.surchargeTotalWithTax).toBe(960);
                assertOrderTotalsAddUp(order);
            });
        });
    });

    // OSS-1507: absolute tax amounts from an ERP
    // Spike B (OSS-1606): the 3.9 cases ported to v4's hook. Tax amounts come only from
    // calculateOrderTaxLines(), once per pricing run, for the whole Order (RFC 6.2, 9b Q1).
    // `calculate()` returns rates. The 3.9 per-line caching is gone: a run always asks, and the
    // request cache keyed on the fingerprint stops a second ask within one request.
    describe('absolute tax amounts', () => {
        let erpCalls: number;
        let erpSurcharge: number;
        // The test orders have no line IDs, and the ERP's answer is matched by ID.
        const erpOrder = (config: Parameters<typeof createOrder>[0]) => {
            const order = createOrder(config);
            order.lines.forEach((line, i) => (line.id = `L${i + 1}`));
            return order;
        };
        /**
         * An ERP that answers for the whole Order. `lineAmount` gives a line's tax, or undefined
         * when the ERP has no answer for it.
         */
        const erp = (
            lineAmount: (line: OrderLine, order: Order) => number | undefined,
            parts?: Partial<Pick<OrderTaxLinesResult, 'shippingLines' | 'surcharges'>> & {
                build?: (order: Order) => Pick<OrderTaxLinesResult, 'shippingLines' | 'surcharges'>;
            },
        ): TaxLineCalculationStrategy => ({
            // The ERP's rate. The amounts come from calculateOrderTaxLines().
            calculate: () => [{ description: 'VAT', taxRate: 5 }],
            calculateOrderTaxLines: async (_ctx, order) => {
                erpCalls++;
                const lines = order.lines.flatMap(line => {
                    const amount = lineAmount(line, order);
                    return amount == null
                        ? []
                        : [{ orderLineId: line.id, taxLines: [{ description: 'VAT', taxRate: 5, amount }] }];
                });
                const built = parts?.build?.(order);
                return {
                    lines,
                    shippingLines: built?.shippingLines ?? [],
                    surcharges: built?.surcharges ?? [],
                };
            },
        });
        // An ERP that rounds 5% tax to the nearest 0.05, and can be made to answer differently.
        const erpStrategy = erp(line => Math.round((line.proratedLinePrice * 0.05) / 5) * 5 + erpSurcharge);
        const withErp = async (strategy: TaxLineCalculationStrategy, fn: () => Promise<void>) => {
            mockConfigService.taxOptions.taxLineCalculationStrategy = strategy;
            try {
                await fn();
            } finally {
                mockConfigService.taxOptions.taxLineCalculationStrategy = erpStrategy;
            }
        };
        const threshold = (minimum: number) =>
            new Promotion({
                id: 95,
                conditions: [{ code: 'gross_threshold', args: [] }],
                promotionConditions: [
                    new PromotionCondition({
                        args: {},
                        code: 'gross_threshold',
                        description: [{ languageCode: LanguageCode.en, value: '' }],
                        check: (_ctx, order) => minimum <= order.subTotalWithTax,
                    }),
                ],
                actions: [{ code: 'fixed_off', args: [] }],
                promotionActions: [
                    new PromotionOrderAction({
                        code: 'fixed_off',
                        description: [{ languageCode: LanguageCode.en, value: '' }],
                        args: {},
                        execute: () => -4075,
                    }),
                ],
            });
        const discountOnSecondLine = new Promotion({
            id: 96,
            conditions: [],
            promotionConditions: [],
            actions: [{ code: 'second_line_off', args: [] }],
            promotionActions: [
                new PromotionItemAction({
                    code: 'second_line_off',
                    description: [{ languageCode: LanguageCode.en, value: '' }],
                    args: {},
                    execute: (_ctx, orderLine) => (orderLine.listPrice === 50000 ? -1000 : 0),
                }),
            ],
        });
        const twoLines = (ctx: RequestContext) =>
            erpOrder({
                ctx,
                lines: [
                    { listPrice: 398975, taxCategory: taxCategoryStandard, quantity: 1 },
                    { listPrice: 50000, taxCategory: taxCategoryStandard, quantity: 1 },
                ],
            });

        beforeAll(() => {
            mockConfigService.taxOptions.taxLineCalculationStrategy = erpStrategy;
        });
        afterAll(() => {
            mockConfigService.taxOptions.taxLineCalculationStrategy = new DefaultTaxLineCalculationStrategy();
        });
        beforeEach(() => {
            erpCalls = 0;
            erpSurcharge = 0;
        });

        it('uses the amount for the line and the order totals', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = erpOrder({
                ctx,
                lines: [{ listPrice: 398975, taxCategory: taxCategoryStandard, quantity: 1 }],
            });
            await orderCalculator.applyPriceAdjustments(ctx, order, [], order.lines);

            // 5% of 3,989.75 is 199.4875, which the ERP rounds to 199.50.
            expect(order.lines[0].proratedLineTax).toBe(19950);
            expect(order.subTotalWithTax).toBe(418925);
        });

        it('judges a promotion on the rate, so it does not turn on and off', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = erpOrder({
                ctx,
                lines: [{ listPrice: 398975, taxCategory: taxCategoryStandard, quantity: 1 }],
            });
            const subTotals: number[] = [];
            for (let i = 0; i < 6; i++) {
                await orderCalculator.applyPriceAdjustments(ctx, order, [threshold(418925)], order.lines);
                subTotals.push(order.subTotal);
            }

            // The rate gives 199.49, one cent under the threshold, so the promotion never applies.
            expect(subTotals).toEqual(Array(6).fill(398975));
            expect(order.subTotalWithTax).toBe(418925);
        });

        // 3.9: "asks again about every line of a cart when one of its lines changes"
        it('asks about the whole cart in one call when one of its lines changes', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = twoLines(ctx);
            await orderCalculator.applyPriceAdjustments(ctx, order, [], order.lines);
            erpCalls = 0;
            order.lines[1].quantity = 2;
            await orderCalculator.applyPriceAdjustments(ctx, order, [], [order.lines[1]]);

            expect(erpCalls).toBe(1);
            expect(order.lines[0].proratedLineTax).toBe(19950);
            expect(order.lines[1].proratedLineTax).toBe(5000);
        });

        // 3.9: "does not ask again about a cart whose lines did not change". v4 doesn't skip a run
        // because the intent is unchanged (6.2, "Caching ERP calls"): catalogue prices can change.
        // Within one request, the runner's request cache asks once (order-pricing-runner.spec).
        it('asks once per pricing run, also when the cart did not change', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = twoLines(ctx);
            await orderCalculator.applyPriceAdjustments(ctx, order, [], order.lines);
            await orderCalculator.applyPriceAdjustments(ctx, order, []);
            expect(erpCalls).toBe(2);
            expect(order.lines[0].proratedLineTax).toBe(19950);
        });

        // An ERP that rounds the tax once on the order total, and puts the rounding difference on
        // the largest line, as SAP does with rounding on totals.
        describe('when the ERP spreads rounding differences across the lines', () => {
            const documentStrategy = erp((orderLine, order) => {
                const lines = order.lines.filter(line => 0 < line.quantity);
                const exact = (line: OrderLine) => (line.proratedLinePrice * 5) / 100;
                const rounded = new Map(lines.map(line => [line, Math.floor(exact(line))]));
                const total = Math.round(lines.reduce((sum, line) => sum + exact(line), 0));
                const largest = lines.reduce((a, b) => (b.proratedLinePrice > a.proratedLinePrice ? b : a));
                const rest = total - [...rounded.values()].reduce((sum, value) => sum + value, 0);
                rounded.set(largest, (rounded.get(largest) ?? 0) + rest);
                return rounded.get(orderLine) ?? 0;
            });
            beforeAll(() => {
                mockConfigService.taxOptions.taxLineCalculationStrategy = documentStrategy;
            });
            afterAll(() => {
                mockConfigService.taxOptions.taxLineCalculationStrategy = erpStrategy;
            });

            it('moves the rounding difference when another line of the cart changes', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = erpOrder({
                    ctx,
                    lines: [
                        { listPrice: 1010, taxCategory: taxCategoryStandard, quantity: 1 },
                        { listPrice: 1030, taxCategory: taxCategoryStandard, quantity: 1 },
                    ],
                });
                await orderCalculator.applyPriceAdjustments(ctx, order, [], order.lines);
                // 50.5 + 51.5 = 102: the line of 1030 is the largest, and takes the difference.
                expect(order.lines.map(line => line.proratedLineTax)).toEqual([50, 52]);
                expect(order.subTotalWithTax - order.subTotal).toBe(102);

                // 3 units of the first line make it the largest: 151.5 + 51.5 = 203.
                order.lines[0].quantity = 3;
                await orderCalculator.applyPriceAdjustments(ctx, order, [], [order.lines[0]]);
                expect(order.lines.map(line => line.proratedLineTax)).toEqual([152, 51]);
                expect(order.subTotalWithTax - order.subTotal).toBe(203);
            });

            it('asks again about the remaining lines when a line is removed from the cart', async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = erpOrder({
                    ctx,
                    lines: [
                        { listPrice: 1010, taxCategory: taxCategoryStandard, quantity: 1 },
                        { listPrice: 1030, taxCategory: taxCategoryStandard, quantity: 1 },
                        { listPrice: 1050, taxCategory: taxCategoryStandard, quantity: 1 },
                    ],
                });
                await orderCalculator.applyPriceAdjustments(ctx, order, [], order.lines);
                // 50.5 + 51.5 + 52.5 = 154.5, rounded to 155, with the difference on the 1050 line.
                expect(order.lines.map(line => line.proratedLineTax)).toEqual([50, 51, 54]);

                order.lines = order.lines.slice(0, 2);
                await orderCalculator.applyPriceAdjustments(ctx, order, []);
                expect(order.lines.map(line => line.proratedLineTax)).toEqual([50, 52]);
                expect(order.subTotalWithTax - order.subTotal).toBe(102);
            });
        });

        // 3.9: "only asks about the changed line of a placed order". v4 asks about the whole
        // Order, and keeps the paid tax of the lines that didn't change (RFC 6.3).
        it('keeps the paid amount of an unchanged line on a placed order', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = twoLines(ctx);
            await orderCalculator.applyPriceAdjustments(ctx, order, [], order.lines);
            order.orderPlacedAt = new Date();
            // The ERP now answers 0.05 higher for every line.
            erpSurcharge = 5;
            erpCalls = 0;
            await orderCalculator.applyPriceAdjustments(ctx, order, [discountOnSecondLine], [order.lines[1]]);

            expect(erpCalls).toBe(1);
            expect(order.lines[0].proratedLineTax).toBe(19950);
            // The discounted line changed, so it takes the new answer: 5% of 490.00, plus 0.05.
            expect(order.lines[1].proratedLineTax).toBe(2455);
        });

        // 3.9: "uses amounts for shipping lines and surcharges, and asks again only when their
        // price changes". The caching half is gone with the 3.9 hooks.
        it('uses amounts for shipping lines and surcharges', async () => {
            const strategy = erp(line => Math.round(line.proratedLinePrice * 0.05), {
                build: order => ({
                    shippingLines: order.shippingLines.map(shippingLine => ({
                        shippingLineId: shippingLine.id,
                        taxLines: [
                            {
                                description: 'shipping tax',
                                taxRate: 20,
                                amount:
                                    Math.round(
                                        (shippingLine.listPrice +
                                            summate(shippingLine.adjustments ?? [], 'amount')) *
                                            0.2,
                                    ) + 1,
                            },
                        ],
                    })),
                    surcharges: order.surcharges.map(surcharge => ({
                        surchargeId: surcharge.id,
                        taxLines: [
                            {
                                description: 'VAT',
                                taxRate: 20,
                                amount: Math.round(surcharge.listPrice * 0.2) + 1,
                            },
                        ],
                    })),
                }),
            });
            await withErp(strategy, async () => {
                const ctx = createRequestContext({ pricesIncludeTax: false });
                const order = erpOrder({
                    ctx,
                    lines: [{ listPrice: 1000, taxCategory: taxCategoryStandard, quantity: 1 }],
                    surcharges: [
                        new Surcharge({
                            id: 'handling',
                            description: 'Handling',
                            listPrice: 1000,
                            listPriceIncludesTax: false,
                            taxLines: [{ description: 'VAT', taxRate: 20 }],
                            sku: 'handling',
                        }),
                    ],
                });
                order.shippingLines = [
                    new ShippingLine({
                        id: 'shipping',
                        listPrice: 500,
                        listPriceIncludesTax: false,
                        adjustments: [],
                        taxLines: [{ description: 'shipping tax', taxRate: 20 }],
                    }),
                ];
                const options = { recalculateShipping: false };
                await orderCalculator.applyPriceAdjustments(ctx, order, [], order.lines, options);

                // The rate would give 100 and 200 of tax.
                expect(order.shippingWithTax).toBe(601);
                expect(order.surcharges[0].priceWithTax).toBe(1201);
                expect(order.shippingLines[0].taxLines[0].amount).toBe(101);

                order.shippingLines[0].adjustments = [
                    {
                        adjustmentSource: 'PROMOTION:1',
                        type: AdjustmentType.PROMOTION,
                        description: 'shipping discount',
                        amount: -100,
                        data: {},
                    },
                ];
                await orderCalculator.applyPriceAdjustments(ctx, order, [], [], {
                    ...options,
                    freezePromotions: true,
                });
                expect(order.shippingWithTax).toBe(481);
            });
        });

        // 3.9: "does not ask again about a line that gave no amounts, as when the ERP is
        // unavailable". An ERP that is down is EstimateOnErrorLayer's job (6.3). A line the ERP
        // has no answer for is taxed from the rate.
        it('taxes a line from the rate when the ERP gives no amount for it', async () => {
            await withErp(
                erp(() => undefined),
                async () => {
                    const ctx = createRequestContext({ pricesIncludeTax: false });
                    const order = erpOrder({
                        ctx,
                        lines: [{ listPrice: 398975, taxCategory: taxCategoryStandard, quantity: 2 }],
                    });
                    await orderCalculator.applyPriceAdjustments(ctx, order, [], order.lines);

                    expect(erpCalls).toBe(1);
                    // 5% of 7,979.50, from the rate.
                    expect(order.lines[0].proratedLineTax).toBe(39898);
                },
            );
        });

        it('keeps a threshold promotion stable when prices include tax', async () => {
            // 5% tax included in the gross price, rounded by the ERP to the nearest 0.05.
            const grossErp = erp(line => Math.round((line.proratedLinePriceWithTax * 5) / 105 / 5) * 5);
            await withErp(grossErp, async () => {
                const ctx = createRequestContext({ pricesIncludeTax: true });
                const order = erpOrder({
                    ctx,
                    lines: [{ listPrice: 418925, taxCategory: taxCategoryStandard, quantity: 1 }],
                });
                const results: Array<[number, number]> = [];
                for (let i = 0; i < 3; i++) {
                    await orderCalculator.applyPriceAdjustments(ctx, order, [threshold(398976)], order.lines);
                    results.push([order.subTotal, order.subTotalWithTax]);
                }

                // The promotion applies on every run, and the ERP's amount for the discounted
                // gross total is taken off it to give the net total.
                expect(new Set(results.map(result => result.join()))).toHaveProperty('size', 1);
                expect(order.subTotalWithTax).toBe(418925 - 4075);
                expect(order.lines[0].proratedLineTax).toBe(
                    Math.round((order.lines[0].proratedLinePriceWithTax * 5) / 105 / 5) * 5,
                );
            });
        });

        it('replaces the amounts of a placed order when asked to recalculate tax', async () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = erpOrder({
                ctx,
                lines: [{ listPrice: 398975, taxCategory: taxCategoryStandard, quantity: 1 }],
            });
            await orderCalculator.applyPriceAdjustments(ctx, order, [], order.lines);
            order.orderPlacedAt = new Date();
            erpSurcharge = 5;
            await orderCalculator.applyPriceAdjustments(ctx, order, [], [], { recalculateTax: true });

            expect(order.lines[0].proratedLineTax).toBe(19955);
        });
    });
});

describe('OrderCalculator with custom TaxLineCalculationStrategy', () => {
    let orderCalculator: OrderCalculator;
    const newYorkStateTaxLine: TaxLine = {
        description: 'New York state sales tax',
        taxRate: 4,
    };
    const nycCityTaxLine: TaxLine = {
        description: 'NYC sales tax',
        taxRate: 4.5,
    };

    /**
     * This strategy uses a completely custom method of calculation based on the Order
     * shipping address, potentially adding multiple TaxLines. This is intended to simulate
     * tax handling as in the US where multiple tax rates can apply based on location data.
     */
    class CustomTaxLineCalculationStrategy implements TaxLineCalculationStrategy {
        calculate(args: CalculateTaxLinesArgs): Promise<TaxLine[]> {
            const { order } = args;
            const taxLines: TaxLine[] = [];
            if (order.shippingAddress?.province === 'New York') {
                taxLines.push(newYorkStateTaxLine);
                if (order.shippingAddress?.city === 'New York City') {
                    taxLines.push(nycCityTaxLine);
                }
            }

            // Return a promise to simulate having called out to
            // and external tax API
            return Promise.resolve(taxLines);
        }
    }

    beforeAll(async () => {
        const module = await createTestModule();
        orderCalculator = module.get(OrderCalculator);
        const mockConfigService = module.get<ConfigService, MockConfigService>(ConfigService);
        mockConfigService.taxOptions = {
            taxZoneStrategy: new DefaultTaxZoneStrategy(),
            taxLineCalculationStrategy: new CustomTaxLineCalculationStrategy(),
            orderTaxCalculationStrategy: new DefaultOrderTaxCalculationStrategy(),
        };
    });

    it('no TaxLines applied', async () => {
        const ctx = createRequestContext({ pricesIncludeTax: false });
        const order = createOrder({
            ctx,
            lines: [
                {
                    listPrice: 1000,
                    taxCategory: taxCategoryStandard,
                    quantity: 2,
                },
                {
                    listPrice: 3499,
                    taxCategory: taxCategoryReduced,
                    quantity: 1,
                },
            ],
        });
        await orderCalculator.applyPriceAdjustments(ctx, order, []);

        expect(order.subTotal).toBe(5499);
        expect(order.subTotalWithTax).toBe(5499);
        expect(order.taxSummary).toEqual([]);
        expect(order.lines[0].taxLines).toEqual([]);
        expect(order.lines[1].taxLines).toEqual([]);
        assertOrderTotalsAddUp(order);
    });

    it('single TaxLines applied', async () => {
        const ctx = createRequestContext({ pricesIncludeTax: false });
        const order = createOrder({
            ctx,
            lines: [
                {
                    listPrice: 1000,
                    taxCategory: taxCategoryStandard,
                    quantity: 2,
                },
                {
                    listPrice: 3499,
                    taxCategory: taxCategoryReduced,
                    quantity: 1,
                },
            ],
        });
        order.shippingAddress = {
            city: 'Rochester',
            province: 'New York',
        };
        await orderCalculator.applyPriceAdjustments(ctx, order, []);

        expect(order.subTotal).toBe(5499);
        expect(order.subTotalWithTax).toBe(5719);
        expect(order.taxSummary).toEqual([
            {
                description: newYorkStateTaxLine.description,
                taxRate: newYorkStateTaxLine.taxRate,
                taxBase: 5499,
                taxTotal: 220,
            },
        ]);
        // Spike A (OSS-1605): since v4 the stored tax lines carry their amounts (RFC 6.1)
        expect(order.lines[0].taxLines).toEqual([{ ...newYorkStateTaxLine, amount: 80 }]);
        expect(order.lines[1].taxLines).toEqual([{ ...newYorkStateTaxLine, amount: 140 }]);
        assertOrderTotalsAddUp(order);
    });

    it('multiple TaxLines applied', async () => {
        const ctx = createRequestContext({ pricesIncludeTax: false });
        const order = createOrder({
            ctx,
            lines: [
                {
                    listPrice: 1000,
                    taxCategory: taxCategoryStandard,
                    quantity: 2,
                },
                {
                    listPrice: 3499,
                    taxCategory: taxCategoryReduced,
                    quantity: 1,
                },
            ],
        });
        order.shippingAddress = {
            city: 'New York City',
            province: 'New York',
        };
        await orderCalculator.applyPriceAdjustments(ctx, order, []);

        expect(order.subTotal).toBe(5499);
        expect(order.subTotalWithTax).toBe(5966);
        expect(order.taxSummary).toEqual([
            {
                description: newYorkStateTaxLine.description,
                taxRate: newYorkStateTaxLine.taxRate,
                taxBase: 5499,
                taxTotal: 220,
            },
            {
                description: nycCityTaxLine.description,
                taxRate: nycCityTaxLine.taxRate,
                taxBase: 5499,
                taxTotal: 247,
            },
        ]);
        // Spike A (OSS-1605): since v4 the stored tax lines carry their amounts (RFC 6.1)
        expect(order.lines[0].taxLines).toEqual([
            { ...newYorkStateTaxLine, amount: 80 },
            { ...nycCityTaxLine, amount: 90 },
        ]);
        expect(order.lines[1].taxLines).toEqual([
            { ...newYorkStateTaxLine, amount: 140 },
            { ...nycCityTaxLine, amount: 157 },
        ]);
        assertOrderTotalsAddUp(order);
    });
});

describe('OrderCalculator with OrderLevelTaxCalculationStrategy', () => {
    let orderCalculator: OrderCalculator;

    beforeAll(async () => {
        const module = await createTestModule();
        orderCalculator = module.get(OrderCalculator);
        const mockConfigService = module.get<ConfigService, MockConfigService>(ConfigService);
        mockConfigService.taxOptions = {
            taxZoneStrategy: new DefaultTaxZoneStrategy(),
            taxLineCalculationStrategy: new DefaultTaxLineCalculationStrategy(),
            orderTaxCalculationStrategy: new OrderLevelTaxCalculationStrategy(),
        };
    });

    // Note: taxCategoryStandard uses a 20% rate, which means these inputs (102, 215)
    // produce the same result for both OrderLevelTaxCalculationStrategy and
    // DefaultOrderTaxCalculationStrategy. This test serves as a regression/integration
    // smoke-check. See order-tax-calculation-strategy.spec.ts for tests with a 21%
    // rate that demonstrate the actual rounding difference between strategies.
    it('calculates order-level totals using grouped rounding', async () => {
        const ctx = createRequestContext({ pricesIncludeTax: false });
        const order = createOrder({
            ctx,
            lines: [
                { listPrice: 102, taxCategory: taxCategoryStandard, quantity: 1 },
                { listPrice: 215, taxCategory: taxCategoryStandard, quantity: 1 },
            ],
        });
        await orderCalculator.applyPriceAdjustments(ctx, order, []);

        // Both lines have 20% standard tax rate.
        // Order-level: round((102+215)*0.20) = round(63.4) = 63
        expect(order.subTotal).toBe(317);
        expect(order.subTotalWithTax).toBe(317 + Math.round(317 * 0.2));

        // taxSummary should be consistent with the totals
        const taxTotal = order.taxSummary.reduce((sum, s) => sum + s.taxTotal, 0);
        expect(order.subTotalWithTax - order.subTotal).toBe(taxTotal);
        assertOrderTotalsAddUp(order);
    });

    it('handles order with shipping', async () => {
        const ctx = createRequestContext({ pricesIncludeTax: false });
        const order = createOrder({
            ctx,
            lines: [{ listPrice: 100, taxCategory: taxCategoryStandard, quantity: 1 }],
        });
        order.shippingLines = [
            new ShippingLine({
                shippingMethodId: mockShippingMethodId,
            }),
        ];
        await orderCalculator.applyPriceAdjustments(ctx, order, []);

        expect(order.subTotal).toBe(100);
        expect(order.shipping).toBe(500);
        expect(order.shippingWithTax).toBe(600);
        expect(order.total).toBe(order.subTotal + 500);
        expect(order.totalWithTax).toBe(order.subTotalWithTax + 600);
        assertOrderTotalsAddUp(order);
    });

    it('applies percentage order promotion correctly with order-level rounding', async () => {
        const percentageOrderAction = new PromotionOrderAction({
            code: 'percentage_order_action',
            description: [{ languageCode: LanguageCode.en, value: '' }],
            args: { discount: { type: 'int' } },
            execute(_ctx, _order, args) {
                const orderTotal = _ctx.channel.pricesIncludeTax ? _order.subTotalWithTax : _order.subTotal;
                return -orderTotal * (args.discount / 100);
            },
        });
        const alwaysTrueCondition = new PromotionCondition({
            args: {},
            code: 'always_true_condition',
            description: [{ languageCode: LanguageCode.en, value: '' }],
            check() {
                return true;
            },
        });
        const promotion = new Promotion({
            id: 1,
            name: '50% off order',
            conditions: [{ code: alwaysTrueCondition.code, args: [] }],
            promotionConditions: [alwaysTrueCondition],
            actions: [
                {
                    code: percentageOrderAction.code,
                    args: [{ name: 'discount', value: '50' }],
                },
            ],
            promotionActions: [percentageOrderAction],
        });
        const ctx = createRequestContext({ pricesIncludeTax: false });
        const order = createOrder({
            ctx,
            lines: [
                { listPrice: 102, taxCategory: taxCategoryStandard, quantity: 1 },
                { listPrice: 215, taxCategory: taxCategoryStandard, quantity: 1 },
            ],
        });
        await orderCalculator.applyPriceAdjustments(ctx, order, [promotion]);

        // subTotal before promo = 317, 50% off = -158, so subTotal = 159
        expect(order.subTotal).toBe(159);
        expect(order.discounts.length).toBe(1);
        expect(order.discounts[0].description).toBe('50% off order');
        // Order-level rounding: tax = round(159 * 0.20) = round(31.8) = 32
        expect(order.subTotalWithTax).toBe(159 + Math.round(159 * 0.2));
        assertOrderTotalsAddUp(order);
    });
});

function createTestModule() {
    return Test.createTestingModule({
        providers: [
            OrderCalculator,
            RequestContextCacheService,
            { provide: TaxRateService, useClass: MockTaxRateService },
            { provide: ShippingCalculator, useValue: { getEligibleShippingMethods: () => [] } },
            {
                provide: ShippingMethodService,
                useValue: {
                    findOne: (ctx: RequestContext) => ({
                        id: mockShippingMethodId,
                        test: () => true,
                        applyQuotes() {
                            return [
                                {
                                    price: 500,
                                    priceIncludesTax: ctx.channel.pricesIncludeTax,
                                    taxRate: 20,
                                },
                            ];
                        },
                    }),
                },
            },
            { provide: ListQueryBuilder, useValue: {} },
            { provide: ConfigService, useClass: MockConfigService },
            { provide: EventBus, useValue: { publish: () => ({}) } },
            { provide: ZoneService, useValue: { getAllWithMembers: () => [] } },
        ],
    }).compile();
}

/**
 * Make sure that the properties which will be displayed to the customer add up in a consistent way.
 */
function assertOrderTotalsAddUp(order: Order) {
    for (const line of order.lines) {
        const pricesIncludeTax = line.listPriceIncludesTax;

        if (pricesIncludeTax) {
            const lineDiscountsAmountWithTaxSum = summate(line.discounts, 'amountWithTax');
            expect(line.linePriceWithTax + lineDiscountsAmountWithTaxSum).toBe(line.proratedLinePriceWithTax);
        } else {
            const lineDiscountsAmountSum = summate(line.discounts, 'amount');
            expect(line.linePrice + lineDiscountsAmountSum).toBe(line.proratedLinePrice);
        }
    }
    const taxableLinePriceSum = summate(order.lines, 'proratedLinePrice');
    const surchargeSum = summate(order.surcharges, 'price');
    // Spike A (OSS-1605): since v4 the subTotal is the lines only, and surcharges have their own total
    expect(order.subTotal).toBe(taxableLinePriceSum);
    expect(order.surchargeTotal).toBe(surchargeSum);

    // Make sure the customer-facing totals also add up
    const displayPriceWithTaxSum = summate(order.lines, 'discountedLinePriceWithTax');
    const surchargeWithTaxSum = summate(order.surcharges, 'priceWithTax');
    const orderDiscountsSum = order.discounts
        .filter(d => d.type === AdjustmentType.DISTRIBUTED_ORDER_PROMOTION)
        .reduce((sum, d) => sum + d.amount, 0);
    const orderDiscountsWithTaxSum = order.discounts
        .filter(d => d.type === AdjustmentType.DISTRIBUTED_ORDER_PROMOTION)
        .reduce((sum, d) => sum + d.amountWithTax, 0);

    // The sum of the display prices + order discounts should in theory exactly
    // equal the subTotalWithTax. In practice, there are occasionally 1cent differences
    // cause by rounding errors. This should be tolerable.
    const differenceBetweenSumAndActual = Math.abs(
        displayPriceWithTaxSum + orderDiscountsWithTaxSum - order.subTotalWithTax,
    );
    expect(differenceBetweenSumAndActual).toBeLessThanOrEqual(1);
    expect(order.surchargeTotalWithTax).toBe(surchargeWithTaxSum);
}
