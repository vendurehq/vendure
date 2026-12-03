import { Adjustment, AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../config/config-helpers';
import { DefaultOrderTaxCalculationStrategy } from '../../config/tax/default-order-tax-calculation-strategy';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { ShippingLine } from '../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../entity/surcharge/surcharge.entity';
import { roundMoney } from '../round-money';
import { StoredTaxLine } from '../tax-utils';

import {
    v3CalculateOrderTotals,
    V3OrderLine,
    V3ShippingLine,
    V3Surcharge,
} from '../../migration-utils/v4_0_order_pricing_v3_arithmetic';
import {
    orderLineDiscounts,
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

const rateLines = (rate: number): StoredTaxLine[] => [{ description: 'VAT', taxRate: rate }];
const splitRateLines = (rate: number): StoredTaxLine[] => [
    { description: 'state', taxRate: rate / 2 },
    { description: 'county', taxRate: rate / 2 },
];
const amountLines = (rate: number, amount: number, taxBase: number): StoredTaxLine[] => [
    { description: 'VAT', taxRate: rate, amount, taxBase },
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
                                fixtures.push({
                                    name: `${name} tax amounts`,
                                    input: {
                                        ...base,
                                        taxLines: amountLines(rate, Math.round(listPrice * 0.19), listPrice),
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

    it('matches the v3 OrderLine getters', () => {
        const fixtures = lineFixtures();
        expect(fixtures.length).toBeGreaterThan(1000);
        for (const { name, input } of fixtures) {
            // v3 stored the order-level shares of a line for its placed quantity
            const line = Object.assign(new OrderLine(input), { v3PlacedQuantityBasis: true });
            const v3 = new V3OrderLine(input);
            const values = orderLinePriceValues(line);
            const fromGetters = Object.fromEntries(Object.keys(values).map(key => [key, v3[key]]));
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
                    for (const taxLines of [
                        rateLines(rate),
                        amountLines(rate, Math.round(listPrice * 0.2), listPrice),
                    ]) {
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
        const fixtures = lineFixtures();
        for (let i = 0; i + 3 < fixtures.length; i += 97) {
            const order = new Order({
                lines: fixtures
                    .slice(i, i + 3)
                    .map(f => Object.assign(new OrderLine(f.input), { v3PlacedQuantityBasis: true })),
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
            expect(new DefaultOrderTaxCalculationStrategy().calculateOrderTotals(order)).toEqual(v3Totals);
        }
    });
});
