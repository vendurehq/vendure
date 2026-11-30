import { Adjustment, AdjustmentType, TaxLine } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../../config/config-helpers';
import { DefaultOrderTaxCalculationStrategy } from '../../config/tax/default-order-tax-calculation-strategy';
import { Order } from '../../entity/order/order.entity';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { ShippingLine } from '../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../entity/surcharge/surcharge.entity';
import { StoredTaxLine } from '../tax-utils';

import {
    orderLineDiscounts,
    orderLinePriceValues,
    orderLineTaxableTotal,
    orderLineUnitPriceChangeSinceAdded,
    orderLineUnitPriceForPromotion,
    shippingLineDiscounts,
    shippingLinePriceValues,
    shippingLineTaxableTotal,
    surchargePriceValues,
    v3OrderTotals,
} from './price-arithmetic';

const adj = (type: AdjustmentType, amount: number, source = `PROMOTION:${type}`): Adjustment => ({
    adjustmentSource: source,
    type,
    description: type,
    amount,
    data: {},
});

const rateLines = (rate: number): TaxLine[] => [{ description: 'VAT', taxRate: rate }];
const splitRateLines = (rate: number): TaxLine[] => [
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
    input: Partial<OrderLine>;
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

    it("stores the unit price of a tax-inclusive line with today's formula (RFC 6.1, 10.49 case)", () => {
        // 13 / 1.24 = 10.48..., so 10 units are 104.8, which rounds to 105. 105 / 10 rounds to 11,
        // but the unit price is 10.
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
        expect(values.unitPrice).toBe(line.unitPrice);
        expect(values.linePrice).toBe(line.linePrice);
    });

    it('matches the OrderLine getters', () => {
        const fixtures = lineFixtures();
        expect(fixtures.length).toBeGreaterThan(1000);
        for (const { name, input } of fixtures) {
            const line = new OrderLine(input);
            const values = orderLinePriceValues(line);
            const fromGetters = Object.fromEntries(Object.keys(values).map(key => [key, (line as any)[key]]));
            expect(values, name).toEqual(fromGetters);
            expect(orderLineDiscounts(line), name).toEqual(line.discounts);
            expect(orderLineTaxableTotal(line), name).toBe(line.getTaxableLineTotal());
            for (const withTax of [false, true]) {
                expect(orderLineUnitPriceForPromotion(line, withTax), name).toBe(
                    line.getUnitPriceForPromotion(withTax),
                );
            }
            expect(orderLineUnitPriceChangeSinceAdded(line, false), name).toBe(
                line.unitPriceChangeSinceAdded,
            );
            expect(orderLineUnitPriceChangeSinceAdded(line, true), name).toBe(
                line.unitPriceWithTaxChangeSinceAdded,
            );
        }
    });

    it('matches the ShippingLine and Surcharge getters', () => {
        for (const listPrice of [0, 13, 500, 999, 1154]) {
            for (const listPriceIncludesTax of [false, true]) {
                for (const rate of rates) {
                    for (const taxLines of [
                        rateLines(rate),
                        amountLines(rate, Math.round(listPrice * 0.2), listPrice),
                    ]) {
                        for (const adjustments of [[], [adj(AdjustmentType.PROMOTION, -333)]]) {
                            const name = `${listPrice} ${listPriceIncludesTax} ${rate} ${JSON.stringify(taxLines)} ${adjustments.length}`;
                            const shippingLine = new ShippingLine({
                                listPrice,
                                listPriceIncludesTax,
                                taxLines,
                                adjustments,
                            });
                            expect(shippingLinePriceValues(shippingLine), name).toEqual({
                                price: shippingLine.price,
                                priceWithTax: shippingLine.priceWithTax,
                                discountedPrice: shippingLine.discountedPrice,
                                discountedPriceWithTax: shippingLine.discountedPriceWithTax,
                            });
                            expect(shippingLineDiscounts(shippingLine), name).toEqual(shippingLine.discounts);
                            expect(shippingLineTaxableTotal(shippingLine), name).toBe(
                                shippingLine.getTaxableTotal(),
                            );
                        }
                        const surcharge = new Surcharge({ listPrice, listPriceIncludesTax, taxLines });
                        expect(surchargePriceValues(surcharge)).toEqual({
                            price: surcharge.price,
                            priceWithTax: surcharge.priceWithTax,
                        });
                    }
                }
            }
        }
    });

    it('matches the default order totals', () => {
        const fixtures = lineFixtures();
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
            expect(v3OrderTotals(order)).toEqual(
                new DefaultOrderTaxCalculationStrategy().calculateOrderTotals(order),
            );
        }
    });
});
