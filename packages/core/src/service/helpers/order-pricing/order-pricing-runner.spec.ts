import {
    AdjustmentType,
    CurrencyCode,
    LanguageCode,
    SurchargeSource,
} from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { recordLoadedLinePrice } from '../../../common/order-pricing/loaded-line-price';
import { ensureConfigLoaded } from '../../../config/config-helpers';
import { ConfigService } from '../../../config/config.service';
import {
    OrderLinePriceResult,
    OrderPriceResult,
    OrderPricingInput,
    OrderPricingStrategy,
} from '../../../config/order/order-pricing-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Market } from '../../../entity/market/market.entity';
import { Store } from '../../../entity/store/store.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { ShippingLine } from '../../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';

import { readStoredPriceResult } from './order-cancellation';
import { OrderPricingValidationError, takeRemovedSurcharges } from './order-price-snapshot';
import { OrderPricingRunner } from './order-pricing-runner';

describe('OrderPricingRunner', () => {
    let calls = 0;
    let fingerprints: string[] = [];
    let nextResult: Partial<OrderPriceResult> = {};
    let lastInput: OrderPricingInput | undefined;
    const strategy: OrderPricingStrategy = {
        priceOrder: (ctx, input) => {
            calls++;
            lastInput = input;
            fingerprints.push(input.fingerprint);
            return Promise.resolve({
                lines: [],
                shippingLines: [],
                surcharges: [],
                promotions: [],
                status: 'final',
                ...nextResult,
            });
        },
    };
    const runner = new OrderPricingRunner(
        {
            orderOptions: {
                orderPricingStrategy: strategy,
                roundingPartLimit: (ctx: RequestContext, order: Order, defaultLimit: number) => defaultLimit,
            },
            entityOptions: { moneyStrategy: {} },
        } as unknown as ConfigService,
        {} as TransactionalConnection,
    );
    const run = {
        changedLineIds: [],
        reason: 'cart' as const,
        options: {},
        promotions: [],
    };

    function createContext(req?: object) {
        return new RequestContext({
            req: req as any,
            apiType: 'shop',
            store: new Store({ id: 1 }),
            market: new Market({ id: 1, storeId: 1, pricesIncludeTax: false, currencyCode: CurrencyCode.USD }),
            authorizedAsOwnerOnly: false,
            languageCode: LanguageCode.en,
            isAuthorized: true,
        });
    }

    function createOrder(couponCodes: string[] = [], id = 1) {
        return new Order({ id, lines: [], shippingLines: [], surcharges: [], couponCodes });
    }

    function reset() {
        calls = 0;
        fingerprints = [];
        nextResult = {};
    }

    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    describe('the rounding part limit', () => {
        const rounding = (priceWithTax: number) => ({
            type: 'rounding',
            description: 'rounding',
            sku: 'DIFF',
            price: priceWithTax,
            priceWithTax,
            taxLines: [],
        });

        it('stores a run whose rounding parts are within the limit as final', async () => {
            reset();
            const order = createOrder();
            nextResult = { surcharges: [rounding(1)] };
            await runner.priceAndStore(createContext(), order, run);
            expect(order.pricingStatus).toBe('final');
            expect(order.pricingProblems).toBeNull();
        });

        // a backfilled or added rounding surcharge isn't the strategy's
        it("doesn't count a rounding surcharge that the strategy doesn't own", async () => {
            reset();
            const order = createOrder();
            order.surcharges = [
                new Surcharge({
                    id: 5,
                    type: 'rounding',
                    sku: 'V3_MIGRATION_ROUNDING',
                    description: 'v3 migration rounding',
                    listPrice: 343,
                    listPriceIncludesTax: true,
                    taxLines: [],
                }),
            ];
            nextResult = { surcharges: [{ ...rounding(343), surchargeId: 5 }] };
            await runner.priceAndStore(createContext(), order, run);
            expect(order.pricingStatus).toBe('final');
            expect(order.pricingProblems).toBeNull();
        });

        // The default limit is one smallest unit of the currency the Order is priced in, not of
        // the request's currency: 100 stored units for JPY at money precision 2, 1 for EUR.
        it("takes the default limit from the priced Order's currency, not the request's", async () => {
            const eurContext = () =>
                new RequestContext({
                    apiType: 'admin',
                    store: new Store({ id: 1 }),
                    market: new Market({
                        id: 1,
                        storeId: 1,
                        pricesIncludeTax: false,
                        currencyCode: CurrencyCode.EUR,
                    }),
                    authorizedAsOwnerOnly: false,
                    languageCode: LanguageCode.en,
                    isAuthorized: true,
                });
            const jpyOrder = () => {
                const order = createOrder();
                order.currencyCode = CurrencyCode.JPY;
                return order;
            };
            reset();
            const withinLimit = jpyOrder();
            nextResult = { surcharges: [rounding(100)] };
            await runner.priceAndStore(eurContext(), withinLimit, run);
            expect(withinLimit.pricingStatus).toBe('final');

            reset();
            const overLimit = jpyOrder();
            nextResult = { surcharges: [rounding(101)] };
            await runner.priceAndStore(eurContext(), overLimit, run);
            expect(overLimit.pricingStatus).toBe('estimate');
            expect(overLimit.pricingProblems).toEqual([
                {
                    code: 'ROUNDING_LIMIT_EXCEEDED',
                    message: 'The rounding parts total 101, over the limit of 100',
                },
            ]);
        });

        it('takes the currency from the working copy, including a change made in the run', async () => {
            reset();
            const switchesToJpy: OrderPricingStrategy = {
                priceOrder: (ctx, input) => {
                    input.order.currencyCode = CurrencyCode.JPY;
                    return strategy.priceOrder(ctx, input);
                },
            };
            const order = createOrder();
            order.currencyCode = CurrencyCode.EUR;
            nextResult = { surcharges: [rounding(100)] };
            const { snapshot } = await runner.priceOrder(createContext(), order, run, switchesToJpy);
            expect(snapshot.status).toBe('final');
        });

        it('stores a run over the limit as an estimate with a problem, and caches it so', async () => {
            reset();
            const ctx = createContext({});
            const order = createOrder();
            nextResult = { surcharges: [rounding(343)] };
            const first = await runner.priceOrder(ctx, order, run);
            const cached = await runner.priceOrder(ctx, order, run);
            expect(calls).toBe(1);
            expect(cached.snapshot.status).toBe('estimate');
            expect(cached.snapshot.problems).toEqual(first.snapshot.problems);
            await runner.priceAndStore(createContext(), order, run);
            expect(order.pricingStatus).toBe('estimate');
            expect(order.pricingProblems).toEqual([
                {
                    code: 'ROUNDING_LIMIT_EXCEEDED',
                    message: 'The rounding parts total 343, over the limit of 1',
                },
            ]);
        });
    });

    // OSS-1821
    describe('surcharge ownership', () => {
        const fee = (overrides: object = {}) => ({
            type: 'surcharge',
            description: 'fee',
            sku: 'FEE',
            price: 100,
            priceWithTax: 100,
            taxLines: [],
            ...overrides,
        });
        const orderWithFee = () =>
            new Order({
                id: 1,
                lines: [],
                shippingLines: [],
                couponCodes: [],
                surcharges: [
                    new Surcharge({ id: 5, sku: 'FEE', description: 'fee', listPrice: 100, taxLines: [] }),
                ],
            });

        it('refuses a run that changes the price of a surcharge the strategy does not own', async () => {
            reset();
            nextResult = { surcharges: [fee({ surchargeId: 5, price: 90, priceWithTax: 90 })] };
            const error = await runner.priceOrder(createContext(), orderWithFee(), run).catch(e => e);
            expect(error).toBeInstanceOf(OrderPricingValidationError);
            expect(error.violations.map((v: any) => [v.invariant, v.part])).toEqual([
                ['intent-surcharge', 'Surcharge:5'],
            ]);
        });

        it('refuses a run that lists a surcharge the Order does not have', async () => {
            reset();
            nextResult = { surcharges: [fee({ surchargeId: 5 }), fee({ surchargeId: 6 })] };
            const error = await runner.priceOrder(createContext(), orderWithFee(), run).catch(e => e);
            expect(error.violations.map((v: any) => [v.invariant, v.part])).toEqual([
                ['intent-surcharge', 'Surcharge:6'],
            ]);
        });

        it("keeps the IDs of the strategy's surcharges while it returns as many", async () => {
            reset();
            const order = orderWithFee();
            order.surcharges.push(
                new Surcharge({
                    id: 7,
                    source: SurchargeSource.PRICING,
                    sku: 'R',
                    description: 'r',
                    taxLines: [],
                }),
            );
            nextResult = {
                surcharges: [fee({ surchargeId: 5 }), fee({ sku: 'R1' }), fee({ sku: 'R2' })],
            };
            await runner.priceAndStore(createContext(), order, run);
            expect(order.surcharges.map(s => [s.id, s.source, s.sku])).toEqual([
                [5, undefined, 'FEE'],
                [7, SurchargeSource.PRICING, 'R1'],
                [undefined, SurchargeSource.PRICING, 'R2'],
            ]);

            nextResult = { surcharges: [fee({ surchargeId: 5 })] };
            await runner.priceAndStore(createContext(), order, run);
            expect(order.surcharges.map(s => s.id)).toEqual([5]);
            expect(takeRemovedSurcharges(order).map(s => [s.id, s.sku])).toEqual([
                [7, 'R1'],
                [undefined, 'R2'],
            ]);
        });

        it("gives a part the strategy's row with the same sku and type before the next free row", async () => {
            reset();
            const order = orderWithFee();
            order.surcharges.push(
                new Surcharge({
                    id: 7,
                    source: SurchargeSource.PRICING,
                    type: 'fee',
                    sku: 'HANDLING',
                    description: 'h',
                    taxLines: [],
                }),
            );
            nextResult = {
                surcharges: [
                    fee({ surchargeId: 5 }),
                    fee({ type: 'rounding', sku: 'ROUNDING' }),
                    fee({ type: 'fee', sku: 'HANDLING' }),
                ],
            };
            await runner.priceAndStore(createContext(), order, run);
            expect(order.surcharges.map(s => [s.id, s.sku])).toEqual([
                [5, 'FEE'],
                [undefined, 'ROUNDING'],
                [7, 'HANDLING'],
            ]);
        });

        it('gives a surcharge that is not saved yet a temporary ID, which the result uses', async () => {
            reset();
            const order = orderWithFee();
            const unsaved = new Surcharge({ sku: 'NEW', description: 'new', listPrice: 50, taxLines: [] });
            order.surcharges.push(unsaved);
            let ids: unknown[] = [];
            const priceOrder = strategy.priceOrder.bind(strategy);
            strategy.priceOrder = (ctx, input) => {
                ids = input.order.surcharges.map(s => s.id);
                return priceOrder(ctx, input);
            };
            try {
                // The strategy's own part comes first, and must not take the new surcharge's place
                nextResult = {
                    surcharges: [
                        fee({ sku: 'PART', price: 7, priceWithTax: 7 }),
                        fee({ surchargeId: 5 }),
                        fee({ surchargeId: 'unsaved-surcharge:1', sku: 'NEW', price: 50, priceWithTax: 50 }),
                    ],
                };
                await runner.priceAndStore(createContext(), order, run);
            } finally {
                strategy.priceOrder = priceOrder;
            }
            expect(ids).toEqual([5, 'unsaved-surcharge:1']);
            expect(unsaved.price).toBe(50);
            expect(order.surcharges.map(s => [s.sku, s.source])).toEqual([
                ['FEE', undefined],
                ['NEW', undefined],
                ['PART', SurchargeSource.PRICING],
            ]);
        });
    });

    describe('request cache (RFC OSS-1571, 6.2)', () => {
        it('hits: prices an order once per fingerprint per request, across copies of the context', async () => {
            reset();
            const ctx = createContext({});
            const first = await runner.priceOrder(ctx, createOrder(), run);
            const second = await runner.priceOrder(ctx.copy(), createOrder(), run);
            expect(calls).toBe(1);
            expect(second.snapshot).toEqual(first.snapshot);
            expect(first.snapshot.totalWithTax).toBe(0);
        });

        // Review of #6139, finding 6
        it('hands out copies: changing one result does not change the next hit', async () => {
            reset();
            const ctx = createContext({});
            nextResult = {
                surcharges: [
                    {
                        type: 'surcharge',
                        description: 'fee',
                        sku: 'FEE',
                        price: 100,
                        priceWithTax: 120,
                        taxLines: [{ description: 'VAT', taxRate: 20, amount: 20 }],
                    },
                ],
            };
            const first = await runner.priceOrder(ctx, createOrder(), run);
            first.result.surcharges[0].price = 1;
            first.snapshot.surcharges[0].price = 1;
            const second = await runner.priceOrder(ctx, createOrder(), run);
            expect(calls).toBe(1);
            expect(second.result.surcharges[0].price).toBe(100);
            expect(second.snapshot.surcharges[0].price).toBe(100);
            expect(second.workingCopy).not.toBe(first.workingCopy);
        });

        // Review of #6139, finding 6
        it('does not cache a run that brings its own working copy', async () => {
            reset();
            const ctx = createContext({});
            const order = createOrder();
            await runner.priceOrder(ctx, order, run);
            const ownCopy = createOrder();
            const priced = await runner.priceOrder(ctx, order, { ...run, workingCopy: ownCopy });
            expect(calls).toBe(2);
            expect(priced.workingCopy).toBe(ownCopy);
        });

        it('misses when the intent changes', async () => {
            reset();
            const ctx = createContext({});
            await runner.priceOrder(ctx, createOrder(), run);
            await runner.priceOrder(ctx, createOrder(['SUMMER']), run);
            await runner.priceOrder(ctx, createOrder(), { ...run, reason: 'checkout' });
            expect(calls).toBe(3);
            expect(new Set(fingerprints).size).toBe(3);
        });

        it('misses for another order with the same intent', async () => {
            reset();
            const ctx = createContext({});
            await runner.priceOrder(ctx, createOrder([], 1), run);
            await runner.priceOrder(ctx, createOrder([], 2), run);
            expect(calls).toBe(2);
        });

        it("misses across requests, and doesn't cache without a request", async () => {
            reset();
            await runner.priceOrder(createContext({}), createOrder(), run);
            await runner.priceOrder(createContext({}), createOrder(), run);
            const noRequest = createContext();
            await runner.priceOrder(noRequest, createOrder(), run);
            await runner.priceOrder(noRequest, createOrder(), run);
            expect(calls).toBe(4);
        });

        it("doesn't cache a run with a strategy other than the configured one", async () => {
            reset();
            const ctx = createContext({});
            const other: OrderPricingStrategy = { priceOrder: (c, input) => strategy.priceOrder(c, input) };
            await runner.priceOrder(ctx, createOrder(), run, other);
            await runner.priceOrder(ctx, createOrder(), run, other);
            expect(calls).toBe(2);
        });
    });

    describe('fingerprint: every input a run reads misses the cache', () => {
        function fullOrder() {
            return new Order({
                id: 1,
                code: 'ABC',
                currencyCode: 'USD' as any,
                couponCodes: [],
                customerId: 3,
                taxZoneId: 2,
                taxCountryCode: 'DE',
                shippingAddress: { countryCode: 'DE' },
                billingAddress: {},
                customFields: { note: 'a' },
                promotions: [],
                lines: [
                    new OrderLine({
                        id: 10,
                        productVariantId: 20,
                        taxCategoryId: 1,
                        quantity: 2,
                        orderPlacedQuantity: 0,
                        listPrice: 1000,
                        listPriceIncludesTax: false,
                        initialListPrice: 1000,
                        adjustments: [],
                        taxLines: [{ description: 'VAT', taxRate: 20 }],
                        customFields: { engraving: 'x' },
                    }),
                ],
                shippingLines: [
                    new ShippingLine({
                        id: 30,
                        shippingMethodId: 1,
                        listPrice: 500,
                        listPriceIncludesTax: false,
                        adjustments: [],
                        taxLines: [{ description: 'VAT', taxRate: 20 }],
                        customFields: { slot: 'am' },
                    }),
                ],
                surcharges: [
                    new Surcharge({
                        id: 40,
                        sku: 'FEE',
                        description: 'fee',
                        listPrice: 100,
                        listPriceIncludesTax: false,
                        taxLines: [{ description: 'VAT', taxRate: 20 }],
                    }),
                ],
            });
        }
        const promotion = (updatedAt: number) => new Promotion({ id: 5, updatedAt: new Date(updatedAt) });
        const paidLine = (unitPrice: number): OrderLinePriceResult => ({
            orderLineId: 10,
            linePrice: unitPrice * 2,
            linePriceWithTax: unitPrice * 2,
            adjustments: [],
            charges: [],
            taxLines: [],
            unitPrice,
            unitPriceWithTax: unitPrice,
            discountedUnitPrice: unitPrice,
            discountedUnitPriceWithTax: unitPrice,
            proratedUnitPrice: unitPrice,
            proratedUnitPriceWithTax: unitPrice,
        });
        type Run = Parameters<OrderPricingRunner['priceOrder']>[2];
        const baseRun = (): Run => ({ ...run, promotions: [promotion(1000)] });

        const changes: Array<[string, (o: Order) => void, (() => Partial<Run>)?]> = [
            ['line quantity', o => (o.lines[0].quantity = 3)],
            ['line list price', o => (o.lines[0].listPrice = 1100)],
            ['line price basis', o => (o.lines[0].listPriceIncludesTax = true)],
            ['line initial list price', o => (o.lines[0].initialListPrice = 900)],
            [
                'line quote',
                o =>
                    Object.assign(o.lines[0], { quotedLinePrice: 1900, quotedQuantity: o.lines[0].quantity }),
            ],
            [
                'stored line price',
                o => {
                    Object.assign(o.lines[0], { linePrice: 1900, linePriceWithTax: 2280 });
                    recordLoadedLinePrice(o.lines[0]);
                },
            ],
            ['line placed quantity', o => (o.lines[0].orderPlacedQuantity = 2)],
            ['line tax category', o => (o.lines[0].taxCategoryId = 2)],
            ['line tax rate', o => (o.lines[0].taxLines = [{ ...o.lines[0].taxLines[0], taxRate: 19 }])],
            [
                'line adjustment',
                o =>
                    (o.lines[0].adjustments = [
                        {
                            adjustmentSource: 'PROMOTION:5',
                            type: AdjustmentType.PROMOTION,
                            description: 'x',
                            amount: -100,
                        },
                    ]),
            ],
            ['line custom fields', o => (o.lines[0].customFields = { engraving: 'y' })],
            // Review of #6139, finding 7
            ['line shipping line', o => (o.lines[0].shippingLineId = 31)],
            ['shipping method', o => (o.shippingLines[0].shippingMethodId = 2)],
            ['shipping option', o => (o.shippingLines[0].shippingOptionCode = 'express')],
            ['shipping price', o => (o.shippingLines[0].listPrice = 600)],
            [
                'shipping tax rate',
                o => (o.shippingLines[0].taxLines = [{ ...o.shippingLines[0].taxLines[0], taxRate: 7 }]),
            ],
            ['shipping custom fields', o => (o.shippingLines[0].customFields = { slot: 'pm' })],
            ['surcharge price', o => (o.surcharges[0].listPrice = 200)],
            ['surcharge description', o => (o.surcharges[0].description = 'other fee')],
            [
                'surcharge tax rate',
                o => (o.surcharges[0].taxLines = [{ ...o.surcharges[0].taxLines[0], taxRate: 7 }]),
            ],
            ['coupon codes', o => (o.couponCodes = ['SUMMER'])],
            // Review of #6151, H1: a cancellation which loaded the Order without its Promotions
            // reused the run of one with them, and wrote no Promotions back
            ['applied promotions', o => (o.promotions = [promotion(1000)])],
            ['applied promotions not loaded', o => ((o as Partial<Order>).promotions = undefined)],
            ['shipping address', o => (o.shippingAddress = { countryCode: 'AT' })],
            ['billing address', o => (o.billingAddress = { countryCode: 'AT' })],
            ['customer', o => (o.customerId = 4)],
            ['tax zone', o => (o.taxZoneId = 3)],
            ['tax country', o => (o.taxCountryCode = 'AT')],
            ['order currency', o => (o.currencyCode = 'EUR' as any)],
            ['order custom fields', o => (o.customFields = { note: 'b' })],
            ['reason', () => undefined, () => ({ reason: 'checkout' })],
            ['options', () => undefined, () => ({ options: { freezePromotions: true } })],
            ['changed lines', () => undefined, () => ({ changedLineIds: [10] })],
            ['shipping selection', () => undefined, () => ({ shippingSelectionChanged: true })],
            ['candidate promotions', () => undefined, () => ({ promotions: [] })],
            ['an edited promotion', () => undefined, () => ({ promotions: [promotion(2000)] })],
            ['previous values', () => undefined, () => ({ previous: { lines: [paidLine(1000)] } })],
        ];

        it('misses when the previous values change', async () => {
            reset();
            const ctx = createContext({});
            await runner.priceOrder(ctx, fullOrder(), {
                ...baseRun(),
                previous: { lines: [paidLine(1000)] },
            });
            await runner.priceOrder(ctx, fullOrder(), { ...baseRun(), previous: { lines: [paidLine(900)] } });
            expect(calls).toBe(2);
        });

        it('gives the strategy a copy of the previous values', async () => {
            reset();
            const previous = { lines: [paidLine(1000)] };
            let received: OrderPricingInput['previous'];
            const recording: OrderPricingStrategy = {
                priceOrder: (_ctx, input) => {
                    received = input.previous;
                    return strategy.priceOrder(_ctx, input);
                },
            };
            await runner.priceOrder(createContext(), fullOrder(), { ...baseRun(), previous }, recording);
            expect(received).toEqual(previous);
            expect(received).not.toBe(previous);
        });

        it('hits when nothing changed', async () => {
            reset();
            const ctx = createContext({});
            await runner.priceOrder(ctx, fullOrder(), baseRun());
            await runner.priceOrder(ctx, fullOrder(), baseRun());
            expect(calls).toBe(1);
        });

        it.each(changes)('misses on a changed %s', async (_, change, runChange) => {
            reset();
            const ctx = createContext({});
            await runner.priceOrder(ctx, fullOrder(), baseRun());
            const changed = fullOrder();
            change(changed);
            await runner.priceOrder(ctx, changed, { ...baseRun(), ...runChange?.() });
            expect(calls).toBe(2);
        });

        it('misses for a Market with another price basis, or another currency', async () => {
            reset();
            const req = {};
            await runner.priceOrder(createContext(req), fullOrder(), baseRun());
            const grossChannel = new RequestContext({
                req: req as any,
                apiType: 'shop',
                store: new Store({ id: 1 }),
                market: new Market({ id: 1, storeId: 1, pricesIncludeTax: true, currencyCode: 'USD' as any }),
                authorizedAsOwnerOnly: false,
                languageCode: LanguageCode.en,
                isAuthorized: true,
            });
            await runner.priceOrder(grossChannel, fullOrder(), baseRun());
            const otherCurrency = new RequestContext({
                req: req as any,
                apiType: 'shop',
                store: new Store({ id: 1 }),
                market: new Market({ id: 1, storeId: 1, pricesIncludeTax: false, currencyCode: 'EUR' as any }),
                authorizedAsOwnerOnly: false,
                languageCode: LanguageCode.en,
                isAuthorized: true,
            });
            await runner.priceOrder(otherCurrency, fullOrder(), baseRun());
            expect(calls).toBe(3);
        });
    });

    describe("the Order's Store, Market and SalesChannel", () => {
        const market = new Market({ id: 2, storeId: 1, pricesIncludeTax: true, currencyCode: 'CHF' as any });
        const marketContext = () =>
            new RequestContext({
                apiType: 'shop',
                store: new Store({ id: 1 }),
                market,
                authorizedAsOwnerOnly: false,
                languageCode: LanguageCode.en,
                isAuthorized: true,
            });

        it('gives the strategy the Market of the context, which the Order records', async () => {
            reset();
            const order = createOrder();
            order.marketId = 2;
            await runner.priceOrder(marketContext(), order, run);
            expect(lastInput?.market).toBe(market);
        });

        it('gives the strategy the Market of the context for an Order which has none yet', async () => {
            reset();
            await runner.priceOrder(marketContext(), createOrder(), run);
            expect(lastInput?.market).toBe(market);
        });

        it('refuses a context in another Market than the Order', async () => {
            reset();
            const order = createOrder();
            order.marketId = 3;
            await expect(runner.priceOrder(marketContext(), order, run)).rejects.toThrow(
                'Order 1 is priced in a context of another Market',
            );
            expect(calls).toBe(0);
        });
    });

    it('throws OrderPricingValidationError and caches nothing when the result breaks an invariant', async () => {
        reset();
        const ctx = createContext({});
        nextResult = {
            surcharges: [
                {
                    surchargeId: 1,
                    type: 'surcharge',
                    description: 'fee',
                    sku: 'FEE',
                    price: 100.5,
                    priceWithTax: 120,
                    taxLines: [],
                },
            ],
        };
        await expect(runner.priceOrder(ctx, createOrder(), run)).rejects.toBeInstanceOf(
            OrderPricingValidationError,
        );
        await expect(runner.priceOrder(ctx, createOrder(), run)).rejects.toBeInstanceOf(
            OrderPricingValidationError,
        );
        expect(calls).toBe(2);
    });
    describe('priceCancellation', () => {
        function placedOrder() {
            return new Order({
                id: 7,
                lines: [
                    new OrderLine({
                        id: 1,
                        quantity: 3,
                        linePrice: 300,
                        linePriceWithTax: 360,
                        unitPrice: 100,
                        unitPriceWithTax: 120,
                        discountedUnitPrice: 100,
                        discountedUnitPriceWithTax: 120,
                        proratedUnitPrice: 100,
                        proratedUnitPriceWithTax: 120,
                        adjustments: [],
                        charges: [],
                        taxLines: [{ description: 'VAT', taxRate: 20, amount: 60 }],
                        cancellationLines: [],
                    }),
                ],
                shippingLines: [],
                surcharges: [],
                promotions: [],
            });
        }
        const cancelOne = { cancelled: [{ orderLineId: 1, quantity: 1 }], cancelShipping: false };

        it('prices from the stored snapshot without calling priceOrder', async () => {
            reset();
            const pricing = await runner.priceCancellation(createContext({}), placedOrder(), cancelOne);
            expect(calls).toBe(0);
            expect('increase' in pricing).toBe(false);
            if (!('increase' in pricing)) {
                expect(pricing.snapshot.totalWithTax).toBe(240);
                expect(pricing.values).toEqual([
                    expect.objectContaining({ orderLineId: 1, quantity: 1, price: 100, priceWithTax: 120 }),
                ]);
            }
        });

        it("uses the strategy's priceCancellation, given the stored parts and the cancelled units", async () => {
            const received: any[] = [];
            const cancellingStrategy: OrderPricingStrategy = {
                ...strategy,
                priceCancellation: (_ctx, order, cancellation, previous) => {
                    received.push({ quantity: order.lines[0].quantity, cancellation, previous });
                    return Promise.resolve({
                        ...previous,
                        lines: previous.lines.map(l => ({
                            ...l,
                            linePrice: 190,
                            linePriceWithTax: 228,
                            taxLines: [{ description: 'VAT', taxRate: 20, amount: 38 }],
                        })),
                    });
                },
            };
            const cancellingRunner = new OrderPricingRunner(
                {
                    orderOptions: { orderPricingStrategy: cancellingStrategy },
                } as unknown as ConfigService,
                {} as TransactionalConnection,
            );
            reset();
            const pricing = await cancellingRunner.priceCancellation(
                createContext({}),
                placedOrder(),
                cancelOne,
            );
            expect(calls).toBe(0);
            expect(received).toHaveLength(1);
            expect(received[0].quantity).toBe(3);
            expect(received[0].cancellation).toEqual({
                lines: [{ orderLineId: 1, quantity: 1 }],
                cancelShipping: false,
            });
            expect(received[0].previous.lines[0].linePrice).toBe(300);
            expect(pricing).toMatchObject({
                values: [{ orderLineId: 1, quantity: 1, price: 110, priceWithTax: 132 }],
            });
        });

        it('passes on a thrown error, and returns the increase when the result raises the total', async () => {
            let fail = true;
            const raisingStrategy: OrderPricingStrategy = {
                ...strategy,
                priceCancellation: (_ctx, _order, _cancelledLines, previous) => {
                    if (fail) {
                        fail = false;
                        return Promise.reject(new Error('ERP down'));
                    }
                    return Promise.resolve({
                        ...previous,
                        lines: previous.lines.map(l => ({
                            ...l,
                            linePrice: 400,
                            linePriceWithTax: 480,
                            taxLines: [{ description: 'VAT', taxRate: 20, amount: 80 }],
                        })),
                    });
                },
            };
            const raisingRunner = new OrderPricingRunner(
                {
                    orderOptions: { orderPricingStrategy: raisingStrategy },
                } as unknown as ConfigService,
                {} as TransactionalConnection,
            );
            const ctx = createContext({});
            await expect(raisingRunner.priceCancellation(ctx, placedOrder(), cancelOne)).rejects.toThrow(
                'ERP down',
            );
            const pricing = await raisingRunner.priceCancellation(ctx, placedOrder(), cancelOne);
            expect(pricing).toEqual({ increase: { orderLineId: null, before: 360, after: 480 } });
        });

        it('throws an OrderPricingValidationError when the result breaks an invariant', async () => {
            const brokenRunner = new OrderPricingRunner(
                {
                    orderOptions: {
                        orderPricingStrategy: {
                            ...strategy,
                            priceCancellation: (
                                _ctx: any,
                                _order: any,
                                _cancelledLines: any,
                                previous: any,
                            ) =>
                                Promise.resolve({
                                    ...previous,
                                    lines: previous.lines.map((l: any) => ({ ...l, linePrice: 100.5 })),
                                }),
                        },
                    },
                } as unknown as ConfigService,
                {} as TransactionalConnection,
            );
            await expect(
                brokenRunner.priceCancellation(createContext({}), placedOrder(), cancelOne),
            ).rejects.toBeInstanceOf(OrderPricingValidationError);
        });

        function runnerWith(priceCancellation: OrderPricingStrategy['priceCancellation']) {
            return new OrderPricingRunner(
                {
                    orderOptions: { orderPricingStrategy: { ...strategy, priceCancellation } },
                } as unknown as ConfigService,
                {} as TransactionalConnection,
            );
        }

        function withShipping(order: Order) {
            order.shippingLines = [
                new ShippingLine({
                    id: 5,
                    price: 500,
                    priceWithTax: 600,
                    adjustments: [],
                    taxLines: [{ description: 'VAT', taxRate: 20, amount: 100 }],
                }),
            ];
            return order;
        }

        it('refuses a result that keeps the price of a cancelled shipping line', async () => {
            const ignoring = runnerWith((_ctx, _order, _cancellation, previous) => Promise.resolve(previous));
            await expect(
                ignoring.priceCancellation(createContext({}), withShipping(placedOrder()), {
                    cancelled: [],
                    cancelShipping: true,
                }),
            ).rejects.toThrow('ShippingLine:5 is not cancelled');
        });

        it('refuses a result that lacks a part of the Order', async () => {
            const omitting = runnerWith((_ctx, _order, _cancellation, previous) =>
                Promise.resolve({ ...previous, lines: [] }),
            );
            await expect(
                omitting.priceCancellation(createContext({}), placedOrder(), cancelOne),
            ).rejects.toThrow('OrderLine:1 is missing');
        });

        const share = (amount: number, amountWithTax: number) =>
            ({
                adjustmentSource: 'PROMOTION:1',
                type: AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
                description: 'order discount',
                amount,
                amountWithTax,
                data: {},
            }) as any;

        /** A placed order whose 3 units share -30 of an order discount. */
        function discountedOrder() {
            const order = placedOrder();
            order.lines[0].adjustments = [share(-30, -36)];
            order.lines[0].taxLines = [{ description: 'VAT', taxRate: 20, amount: 54 }];
            return order;
        }

        /** Cancels one of the 3 units: the remaining 2 keep -20 of the -30. */
        function cancellingOneOf3(orderLevelDiscount?: number) {
            return runnerWith((_ctx, _order, _cancellation, previous) =>
                Promise.resolve({
                    ...previous,
                    ...(orderLevelDiscount !== undefined
                        ? {
                              orderLevelDiscounts: [
                                  { adjustmentSource: 'PROMOTION:1', amount: orderLevelDiscount },
                              ],
                          }
                        : {}),
                    lines: previous.lines.map(l => ({
                        ...l,
                        linePrice: 200,
                        linePriceWithTax: 240,
                        adjustments: l.adjustments.map(a => ({ ...a, amount: -20, amountWithTax: -24 })),
                        taxLines: [{ description: 'VAT', taxRate: 20, amount: 36 }],
                    })),
                }),
            );
        }

        it('takes the discount left on the lines as the amount, and gives the rest to the cancelled units', async () => {
            const pricing = await cancellingOneOf3(-20).priceCancellation(
                createContext({}),
                discountedOrder(),
                cancelOne,
            );
            if ('increase' in pricing) {
                throw new Error('expected a priced cancellation');
            }
            expect(pricing.snapshot.lines[0].adjustments).toEqual([
                expect.objectContaining({ amount: -20, amountWithTax: -24 }),
            ]);
            expect(pricing.values[0].adjustments).toEqual([
                expect.objectContaining({ adjustmentSource: 'PROMOTION:1', amount: -10, amountWithTax: -12 }),
            ]);
        });

        it('rejects a reported amount that is not the discount left on the lines', async () => {
            // -30 is the discount before the cancellation, with the cancelled unit's -10
            await expect(
                cancellingOneOf3(-30).priceCancellation(createContext({}), discountedOrder(), cancelOne),
            ).rejects.toThrow('I6 PROMOTION:1: shares -20/-24/-20 != discount -30');
        });

        it('rejects a result that loses a share of a line without cancelled units', async () => {
            const order = discountedOrder();
            order.lines.push(
                new OrderLine({
                    id: 2,
                    quantity: 1,
                    linePrice: 100,
                    linePriceWithTax: 120,
                    unitPrice: 100,
                    unitPriceWithTax: 120,
                    discountedUnitPrice: 100,
                    discountedUnitPriceWithTax: 120,
                    proratedUnitPrice: 90,
                    proratedUnitPriceWithTax: 108,
                    adjustments: [share(-10, -12)],
                    charges: [],
                    taxLines: [{ description: 'VAT', taxRate: 20, amount: 18 }],
                    cancellationLines: [],
                }),
            );
            // Line 1 keeps -20 and its cancelled unit takes -10, but line 2 drops its -10
            const losingShare = runnerWith((_ctx, _order, _cancellation, previous) =>
                Promise.resolve({
                    ...previous,
                    lines: previous.lines.map(l =>
                        l.orderLineId === 1
                            ? {
                                  ...l,
                                  linePrice: 200,
                                  linePriceWithTax: 240,
                                  adjustments: [share(-20, -24)],
                                  taxLines: [{ description: 'VAT', taxRate: 20, amount: 36 }],
                              }
                            : {
                                  ...l,
                                  adjustments: [share(0, 0)],
                                  taxLines: [{ description: 'VAT', taxRate: 20, amount: 20 }],
                              },
                    ),
                }),
            );
            await expect(losingShare.priceCancellation(createContext({}), order, cancelOne)).rejects.toThrow(
                'I6 PROMOTION:1: remaining shares -20/-24 + cancelled shares -10/-12 != shares before -40/-48',
            );
        });

        it('checks the order-level discounts of a priced line with cancelled units', async () => {
            const order = discountedOrder();
            order.lines[0].orderPlacedQuantity = 3;
            order.lines[0].quantity = 2;
            const [stored] = readStoredPriceResult(order).lines;
            const reducedLine = {
                ...stored,
                linePrice: 200,
                linePriceWithTax: 240,
                adjustments: [share(-20, -24)],
                taxLines: [{ description: 'VAT', taxRate: 20, amount: 36 }],
            };
            reset();
            nextResult = {
                lines: [reducedLine],
                orderLevelDiscounts: [{ adjustmentSource: 'PROMOTION:1', amount: -20 }],
            };
            await expect(runner.priceOrder(createContext({}), order, run)).resolves.toBeDefined();
            reset();
            nextResult = {
                lines: [reducedLine],
                orderLevelDiscounts: [{ adjustmentSource: 'PROMOTION:1', amount: -30 }],
            };
            await expect(runner.priceOrder(createContext({}), order, run)).rejects.toThrow(
                'I6 PROMOTION:1: shares -20/-24/-20 != discount -30',
            );
        });

        it('refuses a result that keeps a value on a line without units, so it cannot come back', async () => {
            const discounting = runnerWith((_ctx, _order, _cancellation, previous) =>
                Promise.resolve({
                    ...previous,
                    lines: previous.lines.map(l => ({
                        ...l,
                        adjustments: [
                            {
                                adjustmentSource: 'ERP_CREDIT',
                                type: AdjustmentType.OTHER,
                                description: 'credit',
                                amount: -l.linePrice,
                                amountWithTax: -l.linePriceWithTax,
                            },
                        ],
                        taxLines: [{ description: 'VAT', taxRate: 20, amount: 0 }],
                    })),
                }),
            );
            await expect(
                discounting.priceCancellation(createContext({}), placedOrder(), {
                    cancelled: [{ orderLineId: 1, quantity: 3 }],
                    cancelShipping: false,
                }),
            ).rejects.toThrow('OrderLine:1 has no units left but is not 0');
        });

        it('refuses a result that keeps a tax base on a line without units', async () => {
            const keepingTaxBase = runnerWith((_ctx, _order, _cancellation, previous) =>
                Promise.resolve({
                    ...previous,
                    lines: previous.lines.map(l => ({
                        ...l,
                        linePrice: 0,
                        linePriceWithTax: 0,
                        adjustments: [],
                        charges: [],
                        taxLines: [{ description: 'VAT', taxRate: 20, amount: 0, taxBase: l.linePrice }],
                    })),
                }),
            );
            await expect(
                keepingTaxBase.priceCancellation(createContext({}), placedOrder(), {
                    cancelled: [{ orderLineId: 1, quantity: 3 }],
                    cancelShipping: false,
                }),
            ).rejects.toThrow('OrderLine:1 has no units left but is not 0');
        });

        it('refuses a result that lists a part twice', async () => {
            const doubling = runnerWith((_ctx, _order, _cancellation, previous) =>
                Promise.resolve({ ...previous, lines: [...previous.lines, ...previous.lines] }),
            );
            await expect(
                doubling.priceCancellation(createContext({}), placedOrder(), cancelOne),
            ).rejects.toThrow('OrderLine:1 is listed more than once');
        });
    });
});
