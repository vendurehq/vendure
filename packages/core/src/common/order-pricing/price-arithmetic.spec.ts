import { Adjustment, AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../config/config-helpers';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { ShippingLine } from '../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../entity/surcharge/surcharge.entity';
import {
    v3CalculateOrderTotals,
    V3OrderLine,
    V3ShippingLine,
    V3Surcharge,
} from '../../migration-utils/v4_0_order_pricing_v3_arithmetic';
import { roundMoney } from '../round-money';
import { StoredTaxLine } from '../tax-utils';

import { recordLoadedLinePrice } from './loaded-line-price';
import {
    lineQuoteOf,
    orderLineDiscounts,
    orderLinePrice,
    orderLinePriceValues,
    orderLineTaxableTotal,
    orderLineUnitPriceChangeSinceAdded,
    orderLineUnitPriceForPromotion,
    rateBasedOrderTotals,
    shippingLineDiscounts,
    shippingLinePriceValues,
    shippingLineTaxableTotal,
    surchargePriceValues,
} from './price-arithmetic';

const adj = (type: AdjustmentType, amount: number, source = `PROMOTION:${type}`): Adjustment => ({
    adjustmentSource: source,
    type,
    description: type,
    amount,
    data: {},
});

// Stored tax lines can carry rates only, so the input does not require the amount of a TaxLine
type LineInput = Omit<Partial<OrderLine>, 'taxLines'> & { taxLines?: StoredTaxLine[] };

const rateLines = (rate: number): StoredTaxLine[] => [{ description: 'VAT', taxRate: rate }];
const splitRateLines = (rate: number): StoredTaxLine[] => [
    { description: 'state', taxRate: rate / 2 },
    { description: 'county', taxRate: rate / 2 },
];

const listPrices = [13, 999, 1154, 2470, 12345];
const rates = [0, 10, 19, 24];
const quantities = [0, 1, 3, 10];
const adjustmentSets: Array<(qty: number) => Adjustment[]> = [
    () => [],
    () => [adj(AdjustmentType.PROMOTION, -100)],
    () => [adj(AdjustmentType.DISTRIBUTED_ORDER_PROMOTION, -333)],
    () => [
        adj(AdjustmentType.PROMOTION, -217, 'PROMOTION:1'),
        adj(AdjustmentType.PROMOTION, -101, 'PROMOTION:2'),
        adj(AdjustmentType.DISTRIBUTED_ORDER_PROMOTION, -77, 'PROMOTION:3'),
        adj(AdjustmentType.DISTRIBUTED_ORDER_PROMOTION, -50, 'PROMOTION:3'),
    ],
    () => [adj(AdjustmentType.OTHER, -40)],
];

interface LineFixture {
    name: string;
    input: Omit<Partial<OrderLine>, 'taxLines'> & { taxLines?: StoredTaxLine[] };
}

/**
 * The fixtures that v3 and v4 store on the same basis. v3 stored the order-level shares of a line
 * with cancelled units for its placed quantity; v4 stores every adjustment for the current one.
 */
function sameBasisFixtures(): LineFixture[] {
    return lineFixtures().filter(({ input }) => (input.orderPlacedQuantity ?? 0) <= (input.quantity ?? 0));
}

function lineFixtures(): LineFixture[] {
    const fixtures: LineFixture[] = [];
    for (const listPrice of listPrices) {
        for (const listPriceIncludesTax of [false, true]) {
            for (const rate of rates) {
                for (const quantity of quantities) {
                    adjustmentSets.forEach((makeAdjustments, a) => {
                        for (const placed of [0, quantity + 2]) {
                            const base = {
                                listPrice,
                                listPriceIncludesTax,
                                initialListPrice: listPrice + 7,
                                quantity,
                                orderPlacedQuantity: placed,
                                adjustments: makeAdjustments(quantity),
                            };
                            const name = `${listPrice} ${listPriceIncludesTax ? 'gross' : 'net'} ${rate}% x${quantity} adj${a} placed${placed}`;
                            fixtures.push({ name, input: { ...base, taxLines: rateLines(rate) } });
                            if (a === 3 && placed === 0) {
                                fixtures.push({
                                    name: `${name} split`,
                                    input: { ...base, taxLines: splitRateLines(rate) },
                                });
                                fixtures.push({
                                    name: `${name} quoted`,
                                    input: {
                                        ...base,
                                        taxLines: rateLines(rate),
                                        quotedLinePrice: listPrice * Math.max(quantity, 1) - 3,
                                        quotedQuantity: Math.max(quantity, 1),
                                    },
                                });
                            }
                        }
                    });
                }
            }
        }
    }
    return fixtures;
}

describe('price-arithmetic', () => {
    it('gives each price value as orderLinePrice computes it on its own', () => {
        let seed = 7;
        const next = (max: number) => {
            seed = (seed * 16807) % 2147483647;
            return seed % max;
        };
        const P = AdjustmentType.PROMOTION;
        const D = AdjustmentType.DISTRIBUTED_ORDER_PROMOTION;
        for (let i = 0; i < 2000; i++) {
            const quantity = next(5);
            const quoted = next(3) === 0;
            const line = {
                listPrice: 1 + next(20000),
                listPriceIncludesTax: next(2) === 0,
                quantity,
                adjustments: Array.from({ length: next(4) }, () => adj(next(2) ? P : D, -next(3000))),
                taxLines: next(4)
                    ? [{ description: 'VAT', taxRate: [0, 5, 7, 19, 20][next(5)], amount: 0 }]
                    : [],
                quotedLinePrice: quoted ? 1 + next(50000) : null,
                quotedQuantity: quoted ? quantity : null,
            };
            const q = line.quantity;
            expect(orderLinePriceValues(line)).toEqual({
                unitPrice: orderLinePrice(line, false, 1),
                unitPriceWithTax: orderLinePrice(line, true, 1),
                discountedUnitPrice: orderLinePrice(line, false, 1, P),
                discountedUnitPriceWithTax: orderLinePrice(line, true, 1, P),
                proratedUnitPrice: orderLinePrice(line, false, 1, 'all'),
                proratedUnitPriceWithTax: orderLinePrice(line, true, 1, 'all'),
                linePrice: orderLinePrice(line, false, q),
                linePriceWithTax: orderLinePrice(line, true, q),
                discountedLinePrice: orderLinePrice(line, false, q, P),
                discountedLinePriceWithTax: orderLinePrice(line, true, q, P),
                proratedLinePrice: orderLinePrice(line, false, q, 'all'),
                proratedLinePriceWithTax: orderLinePrice(line, true, q, 'all'),
            });
        }
    });

    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    it('prices a tax-inclusive unit and line separately, so the unit price is not the line price / quantity', () => {
        // 13 / 1.24 = 10.48..., so the unit price rounds to 10, while 10 units are 104.8, which
        // rounds to 105.
        const line = new OrderLine({
            listPrice: 13,
            listPriceIncludesTax: true,
            quantity: 10,
            adjustments: [],
            taxLines: rateLines(24),
        });
        const values = orderLinePriceValues(line);
        expect(values.linePrice).toBe(105);
        expect(values.unitPrice).toBe(10);
        const v3 = new V3OrderLine(line);
        expect(values.unitPrice).toBe(v3.unitPrice);
        expect(values.linePrice).toBe(v3.linePrice);
    });

    it('gives promotions the unrounded unit price in the other tax basis', () => {
        // 1000 / 1.19 = 840.336..., which unitPrice rounds to 840
        const line = new OrderLine({
            listPrice: 1000,
            listPriceIncludesTax: true,
            quantity: 3,
            adjustments: [],
            taxLines: rateLines(19),
        });
        expect(orderLinePriceValues(line).unitPrice).toBe(840);
        expect(orderLineUnitPriceForPromotion(line, false)).toBeCloseTo(1000 / 1.19, 10);
        expect(orderLineUnitPriceForPromotion(line, true)).toBe(1000);
    });

    // OSS-1839: the tax amounts of a pricing strategy are final values. During a run, the parts are
    // priced from their rates, whatever amounts their tax lines carry.
    it('prices parts with tax amounts as with their rates alone', () => {
        const withAmounts: StoredTaxLine[] = [
            { description: 'VAT', taxRate: 20, amount: 605, taxBase: 3000 },
        ];
        const ratesOnly = rateLines(20);
        for (const listPriceIncludesTax of [false, true]) {
            const line = (taxLines: StoredTaxLine[]) =>
                new OrderLine({
                    listPrice: 1000,
                    listPriceIncludesTax,
                    quantity: 3,
                    adjustments: [adj(AdjustmentType.PROMOTION, -300)],
                    taxLines,
                });
            expect(orderLinePriceValues(line(withAmounts))).toEqual(orderLinePriceValues(line(ratesOnly)));
            expect(orderLineDiscounts(line(withAmounts))).toEqual(orderLineDiscounts(line(ratesOnly)));
            const shippingLine = (taxLines: StoredTaxLine[]) =>
                new ShippingLine({ listPrice: 500, listPriceIncludesTax, adjustments: [], taxLines });
            expect(shippingLinePriceValues(shippingLine(withAmounts))).toEqual(
                shippingLinePriceValues(shippingLine(ratesOnly)),
            );
            const surcharge = (taxLines: StoredTaxLine[]) =>
                new Surcharge({ listPrice: 1000, listPriceIncludesTax, taxLines });
            expect(surchargePriceValues(surcharge(withAmounts))).toEqual(
                surchargePriceValues(surcharge(ratesOnly)),
            );
        }
        expect(
            surchargePriceValues(
                new Surcharge({ listPrice: 1000, listPriceIncludesTax: false, taxLines: withAmounts }),
            ).priceWithTax,
        ).toBe(1200);
    });

    // OSS-1839
    describe('lineQuoteOf', () => {
        const none = { quotedLinePrice: null, quotedQuantity: null };
        const line = (input: LineInput) =>
            new OrderLine({ listPrice: 333, listPriceIncludesTax: false, quantity: 3, ...input });
        const stored = (input: LineInput) => {
            const l = line({ linePriceWithTax: 0, ...input });
            recordLoadedLinePrice(l);
            return l;
        };

        it('takes the quote that the run gave, for its quantity only', () => {
            expect(lineQuoteOf(stored({ linePrice: 999, quotedLinePrice: 1000, quotedQuantity: 3 }))).toEqual(
                {
                    quotedLinePrice: 1000,
                    quotedQuantity: 3,
                },
            );
            expect(lineQuoteOf(stored({ linePrice: 1000, quotedLinePrice: null }))).toEqual(none);
            expect(lineQuoteOf(line({ quantity: 2, quotedLinePrice: 1000, quotedQuantity: 3 }))).toEqual(
                none,
            );
        });

        it('takes a stored line price that differs from the list price times the quantity', () => {
            expect(lineQuoteOf(stored({ linePrice: 1000 }))).toEqual({
                quotedLinePrice: 1000,
                quotedQuantity: 3,
            });
            const gross = stored({ listPriceIncludesTax: true, linePrice: 833, linePriceWithTax: 1000 });
            expect(lineQuoteOf(gross)).toEqual({ quotedLinePrice: 1000, quotedQuantity: 3 });
        });

        it('has no quote once the quantity differs from the stored one', () => {
            const l = stored({ linePrice: 1000 });
            l.quantity = 4;
            expect(lineQuoteOf(l)).toEqual(none);
        });

        it('has no quote for a line priced from its list price, or never stored', () => {
            expect(lineQuoteOf(stored({ linePrice: 999 }))).toEqual(none);
            // The price of 2 units, loaded after the quantity was saved and before it was priced
            expect(lineQuoteOf(stored({ linePrice: 666 }))).toEqual(none);
            expect(lineQuoteOf(line({ linePrice: 1000, linePriceWithTax: 1200 }))).toEqual(none);
            expect(lineQuoteOf(stored({ linePrice: 0 }))).toEqual(none);
            expect(lineQuoteOf(stored({ linePrice: 1000, quantity: 0 }))).toEqual(none);
        });

        // A quoted line's listPrice is its quote's unit price (setOrderLinePrices), which is also
        // the unitPrice it was stored with. So a new quantity is priced at the stored unit price.
        it('prices a new quantity at the stored unit price', () => {
            for (const listPriceIncludesTax of [false, true]) {
                const quoted = line({
                    listPriceIncludesTax,
                    taxLines: rateLines(20),
                    quotedLinePrice: 1000,
                    quotedQuantity: 3,
                });
                const storedUnitPrice = listPriceIncludesTax
                    ? orderLinePriceValues(quoted).unitPriceWithTax
                    : orderLinePriceValues(quoted).unitPrice;
                expect(storedUnitPrice).toBe(quoted.listPrice);
                const l = stored({
                    listPriceIncludesTax,
                    taxLines: rateLines(20),
                    linePrice: listPriceIncludesTax ? 833 : 1000,
                    linePriceWithTax: listPriceIncludesTax ? 1000 : 1200,
                });
                l.quantity = 4;
                expect(lineQuoteOf(l)).toEqual(none);
                const price = orderLinePriceValues(l);
                expect(listPriceIncludesTax ? price.linePriceWithTax : price.linePrice).toBe(
                    storedUnitPrice * 4,
                );
            }
        });

        // A real quote can equal the list price times the quantity. The line then prices the same
        // with and without the quote, so reading it as unquoted changes nothing.
        it('prices a quote equal to the list price times the quantity as the quote', () => {
            for (const listPriceIncludesTax of [false, true]) {
                const input = { listPriceIncludesTax, taxLines: rateLines(19), listPrice: 333 };
                const l = stored({ ...input, linePrice: 999, linePriceWithTax: 999 });
                expect(lineQuoteOf(l)).toEqual(none);
                const quoted = line({ ...input, quotedLinePrice: 999, quotedQuantity: 3 });
                expect(orderLinePriceValues(l)).toEqual(orderLinePriceValues(quoted));
            }
        });

        // The guard assumes that an unquoted line is stored at a whole number of list prices. A
        // MoneyStrategy that rounds the total to a step of 5 stores 1005 for one unit at 1003, and
        // the line is then read as a quote of 1005 for that quantity.
        it('reads a line stored by a step-rounding MoneyStrategy as a quote', () => {
            const l = stored({ listPrice: 1003, quantity: 1, linePrice: 1005 });
            expect(lineQuoteOf(l)).toEqual({ quotedLinePrice: 1005, quotedQuantity: 1 });
            l.quantity = 2;
            expect(lineQuoteOf(l)).toEqual(none);
        });

        // A row stored after its quantity was saved and before it was priced (2 units at 2, saved
        // as 3 units) is the same row as a quote of 6 for 4 units at a unit price of 2: no rule
        // that reads the row can tell them apart. Reading a whole number of unit prices as
        // unquoted misreads a quote only when its unit price is at most half its quantity, in
        // minor units, and then by at most half a minor unit per unit.
        it('misreads a quote as unquoted only below half a minor unit per unit', () => {
            for (let quantity = 1; quantity <= 40; quantity++) {
                for (let quote = 1; quote <= 400; quote++) {
                    const unitPrice = roundMoney(quote / quantity);
                    const wholeUnitPrices = unitPrice > 0 && quote % unitPrice === 0;
                    // The row that the quote leaves: its list price is the quote's unit price
                    const l = stored({ listPrice: unitPrice, quantity, linePrice: quote });
                    expect(lineQuoteOf(l), `${quote} for ${quantity}`).toEqual(
                        wholeUnitPrices ? none : { quotedLinePrice: quote, quotedQuantity: quantity },
                    );
                    if (!wholeUnitPrices || quote === unitPrice * quantity) {
                        continue;
                    }
                    expect(unitPrice).toBeLessThanOrEqual(quantity / 2);
                    expect(Math.abs(quote - unitPrice * quantity)).toBeLessThanOrEqual(quantity / 2);
                }
            }
        });
    });

    it('matches the v3 OrderLine getters', () => {
        const fixtures = sameBasisFixtures();
        expect(fixtures.length).toBeGreaterThan(1000);
        for (const { name, input } of fixtures) {
            const line = new OrderLine(input);
            const v3 = new V3OrderLine(input);
            const values = orderLinePriceValues(line);
            const fromGetters = Object.fromEntries(
                Object.keys(values).map(key => [key, v3[key as keyof typeof v3]]),
            );
            expect(values, name).toEqual(fromGetters);
            expect(orderLineDiscounts(line), name).toEqual(v3.discounts);
            expect(orderLineTaxableTotal(line), name).toBe(v3.getTaxableLineTotal());
            for (const withTax of [false, true]) {
                // v3 rounded the unit price of a line without a quote; v4 doesn't
                const unitPrice = orderLineUnitPriceForPromotion(line, withTax);
                expect(input.quotedLinePrice == null ? roundMoney(unitPrice) : unitPrice, name).toBe(
                    v3.getUnitPriceForPromotion(withTax),
                );
            }
            expect(orderLineUnitPriceChangeSinceAdded(line, false), name).toBe(v3.unitPriceChangeSinceAdded);
            expect(orderLineUnitPriceChangeSinceAdded(line, true), name).toBe(
                v3.unitPriceWithTaxChangeSinceAdded,
            );
        }
    });

    // The one deliberate change from the v3 getters: v3 divided distributed and other adjustments
    // by Math.max(undefined, quantity), which is NaN, on a line without orderPlacedQuantity.
    it('spreads distributed adjustments over the quantity of a line without orderPlacedQuantity', () => {
        const input = {
            listPrice: 1154,
            listPriceIncludesTax: false,
            initialListPrice: 1154,
            quantity: 3,
            adjustments: [adj(AdjustmentType.DISTRIBUTED_ORDER_PROMOTION, -333)],
            taxLines: rateLines(19),
        };
        const values = orderLinePriceValues(new OrderLine(input));
        expect(values).toEqual(orderLinePriceValues(new OrderLine({ ...input, orderPlacedQuantity: 0 })));
        expect(values.proratedLinePrice).toBe(1154 * 3 - 333);
        expect(new V3OrderLine(input).proratedLinePrice).toBeNaN();
    });

    it('matches the v3 ShippingLine and Surcharge getters', () => {
        for (const listPrice of [0, 13, 500, 999, 1154]) {
            for (const listPriceIncludesTax of [false, true]) {
                for (const rate of rates) {
                    for (const taxLines of [rateLines(rate), splitRateLines(rate)]) {
                        for (const adjustments of [[], [adj(AdjustmentType.PROMOTION, -333)]]) {
                            const name = `${listPrice} ${listPriceIncludesTax} ${rate} ${JSON.stringify(taxLines)} ${adjustments.length}`;
                            const input = { listPrice, listPriceIncludesTax, taxLines, adjustments };
                            const shippingLine = new ShippingLine(input);
                            const v3 = new V3ShippingLine(input);
                            expect(shippingLinePriceValues(shippingLine), name).toEqual({
                                price: v3.price,
                                priceWithTax: v3.priceWithTax,
                                discountedPrice: v3.discountedPrice,
                                discountedPriceWithTax: v3.discountedPriceWithTax,
                            });
                            expect(shippingLineDiscounts(shippingLine), name).toEqual(v3.discounts);
                            expect(shippingLineTaxableTotal(shippingLine), name).toBe(v3.getTaxableTotal());
                        }
                        const surcharge = new Surcharge({ listPrice, listPriceIncludesTax, taxLines });
                        const v3Surcharge = new V3Surcharge({ listPrice, listPriceIncludesTax, taxLines });
                        expect(surchargePriceValues(surcharge)).toEqual({
                            price: v3Surcharge.price,
                            priceWithTax: v3Surcharge.priceWithTax,
                        });
                    }
                }
            }
        }
    });

    it('matches the default order totals over the v3 getters', () => {
        const fixtures = sameBasisFixtures();
        for (let i = 0; i + 3 < fixtures.length; i += 97) {
            const order = new Order({
                lines: fixtures.slice(i, i + 3).map(f => new OrderLine(f.input)),
                shippingLines: [
                    new ShippingLine({
                        listPrice: 1154,
                        listPriceIncludesTax: true,
                        taxLines: rateLines(19),
                        adjustments: [adj(AdjustmentType.PROMOTION, -100)],
                    }),
                ],
                surcharges: [
                    new Surcharge({ listPrice: -333, listPriceIncludesTax: false, taxLines: rateLines(10) }),
                ],
            });
            const v3Totals = v3CalculateOrderTotals({
                lines: order.lines.map(l => new V3OrderLine(l)),
                shippingLines: order.shippingLines.map(l => new V3ShippingLine(l)),
                // The subTotal is the lines only. Surcharges are in Order.surchargeTotal.
                surcharges: [],
            });
            expect(rateBasedOrderTotals(order)).toEqual(v3Totals);
        }
    });
});
