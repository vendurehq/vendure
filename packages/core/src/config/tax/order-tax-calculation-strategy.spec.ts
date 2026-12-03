import { AdjustmentType, TaxLine } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { pricingRunTotals, rateTaxAmounts } from '../../common/order-pricing/group-rounded-tax';
import { TaxRateLine } from '../../common/order-pricing/order-price-snapshot-types';
import { hasTaxAmounts } from '../../common/tax-utils';
import { Order } from '../../entity/order/order.entity';
import { ShippingLine } from '../../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../../entity/surcharge/surcharge.entity';
import { defineLivePrices } from '../../service/helpers/order-pricing/order-pricing-working-copy';
import { createOrder, createRequestContext, taxCategoryStandard } from '../../testing/order-test-utils';
import { ensureConfigLoaded } from '../config-helpers';

import { DefaultOrderTaxCalculationStrategy } from './default-order-tax-calculation-strategy';
import { OrderLevelTaxCalculationStrategy } from './order-level-tax-calculation-strategy';
import { OrderTaxCalculationStrategy, OrderTaxRounding } from './order-tax-calculation-strategy';

// The price fields of the parts are stored. The strategies read them from a pricing working copy,
// whose prices are live. Vendure adds up the totals, rounded as the strategy's taxRounding says.
// Sets rates on a part, as the pricing pipeline does. The amounts are set from the rates when the
// totals or the summary are read, except on a part whose tax lines have absolute amounts.
const rates = (taxLines: TaxRateLine[]): TaxLine[] => taxLines.map(t => ({ amount: 0, ...t }));
const withRateAmounts = (order: Order, taxRounding: OrderTaxRounding = 'line') => {
    defineLivePrices(order);
    for (const [part, taxLines] of rateTaxAmounts(order, taxRounding)) {
        if (!hasTaxAmounts(part.taxLines)) {
            part.taxLines = taxLines;
        }
    }
};
const totalsOf = (strategy: OrderTaxCalculationStrategy, order: Order) => {
    withRateAmounts(order, strategy.taxRounding);
    return pricingRunTotals(order, strategy.taxRounding);
};
const summaryOf = (strategy: OrderTaxCalculationStrategy, order: Order) => {
    withRateAmounts(order, strategy.taxRounding);
    return strategy.calculateTaxSummary(order);
};

describe('OrderTaxCalculationStrategy', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    describe('DefaultOrderTaxCalculationStrategy', () => {
        const strategy = new DefaultOrderTaxCalculationStrategy();

        it('sums per-line totals for a single tax rate', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [
                    { listPrice: 300, taxCategory: taxCategoryStandard, quantity: 2 },
                    { listPrice: 1000, taxCategory: taxCategoryStandard, quantity: 1 },
                ],
            });
            order.lines.forEach(l => (l.taxLines = rates([{ taxRate: 5, description: 'tax a' }])));

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);

            expect(totals.subTotal).toBe(1600);
            expect(totals.subTotalWithTax).toBe(1680);
            expect(taxSummary).toEqual([{ description: 'tax a', taxRate: 5, taxBase: 1600, taxTotal: 80 }]);
        });

        it('includes surcharges with multiple tax lines in totals and summary', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [{ listPrice: 300, taxCategory: taxCategoryStandard, quantity: 2 }],
                surcharges: [
                    new Surcharge({
                        description: 'Extra',
                        listPrice: 400,
                        listPriceIncludesTax: false,
                        taxLines: [
                            { description: 'tax 50', taxRate: 50 },
                            { description: 'tax 20', taxRate: 20 },
                        ],
                        sku: 'extra',
                    }),
                ],
            });
            order.lines[0].taxLines = rates([{ taxRate: 5, description: 'tax a' }]);

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);

            // The subTotal is the lines only. Surcharges are in Order.surchargeTotal.
            expect(totals.subTotal).toBe(600);
            expect(totals.subTotalWithTax).toBe(630);
            expect(taxSummary).toEqual([
                { description: 'tax a', taxRate: 5, taxBase: 600, taxTotal: 30 },
                { description: 'tax 50', taxRate: 50, taxBase: 400, taxTotal: 200 },
                { description: 'tax 20', taxRate: 20, taxBase: 400, taxTotal: 80 },
            ]);
        });

        it('handles shipping lines', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [{ listPrice: 300, taxCategory: taxCategoryStandard, quantity: 2 }],
            });
            order.lines[0].taxLines = rates([{ taxRate: 5, description: 'tax a' }]);
            order.shippingLines = [
                new ShippingLine({
                    listPrice: 500,
                    listPriceIncludesTax: false,
                    adjustments: [],
                    taxLines: [{ taxRate: 20, description: 'shipping tax' }],
                }),
            ];

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);

            expect(totals.subTotal).toBe(600);
            expect(totals.shipping).toBe(500);
            expect(totals.shippingWithTax).toBe(600);
            expect(taxSummary).toHaveLength(2);
            expect(taxSummary).toEqual(
                expect.arrayContaining([
                    { description: 'tax a', taxRate: 5, taxBase: 600, taxTotal: 30 },
                    { description: 'shipping tax', taxRate: 20, taxBase: 500, taxTotal: 100 },
                ]),
            );
        });

        it('handles lines with no taxLines gracefully', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [{ listPrice: 100, taxCategory: taxCategoryStandard, quantity: 1 }],
            });
            order.lines[0].taxLines = rates([]);

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);

            expect(totals.subTotal).toBe(100);
            expect(totals.subTotalWithTax).toBe(100);
            expect(taxSummary).toEqual([]);
        });

        it('returns zeroed totals and an empty summary when order relations are undefined', () => {
            // An Order whose `lines`, `surcharges` and `shippingLines` relations have not
            // been loaded exercises the `?? []` fallbacks in both methods.
            const order = new Order({});

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);

            expect(totals).toEqual({ subTotal: 0, subTotalWithTax: 0, shipping: 0, shippingWithTax: 0 });
            expect(taxSummary).toEqual([]);
        });

        it('skips a line whose taxLines relation is undefined', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [{ listPrice: 100, taxCategory: taxCategoryStandard, quantity: 1 }],
            });
            // taxLines undefined (relation not loaded) rather than an empty array:
            // exercises the optional-chaining branch in `!line.taxLines?.length`.
            order.lines[0].taxLines = undefined as any;

            const taxSummary = summaryOf(strategy, order);

            expect(taxSummary).toEqual([]);
        });

        it('produces a zero-tax summary row for a zero-rate tax line', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [{ listPrice: 300, taxCategory: taxCategoryStandard, quantity: 2 }],
            });
            // taxRate 0 -> `proportionOfTotalRate` takes the `: 0` branch, avoiding
            // a division by the zero total rate.
            order.lines[0].taxLines = rates([{ taxRate: 0, description: 'zero-rate' }]);

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);

            expect(totals.subTotal).toBe(600);
            expect(totals.subTotalWithTax).toBe(600);
            expect(taxSummary).toEqual([{ description: 'zero-rate', taxRate: 0, taxBase: 600, taxTotal: 0 }]);
        });

        // OSS-1507: an ERP returns the absolute tax, rounded its own way (199.4875 becomes 199.50).
        it('uses the absolute tax amounts of the tax lines', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [{ listPrice: 398975, taxCategory: taxCategoryStandard, quantity: 1 }],
            });
            order.lines[0].taxLines = rates([
                { taxRate: 5, description: 'VAT', amount: 19950, taxBase: 398975 } as any,
            ]);

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);

            expect(totals.subTotal).toBe(398975);
            expect(totals.subTotalWithTax).toBe(418925);
            expect(taxSummary).toEqual([
                { description: 'VAT', taxRate: 5, taxBase: 398975, taxTotal: 19950 },
            ]);
        });

        it('splits the tax of a line between its tax lines by their amounts', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [{ listPrice: 1000, taxCategory: taxCategoryStandard, quantity: 1 }],
            });
            order.lines[0].taxLines = rates([
                { taxRate: 10, description: 'state', amount: 101, taxBase: 1000 } as any,
                { taxRate: 10, description: 'city', amount: 99, taxBase: 1000 } as any,
            ]);

            const taxSummary = summaryOf(strategy, order);

            expect(taxSummary).toEqual([
                { description: 'state', taxRate: 10, taxBase: 1000, taxTotal: 101 },
                { description: 'city', taxRate: 10, taxBase: 1000, taxTotal: 99 },
            ]);
        });
    });

    describe('OrderLevelTaxCalculationStrategy', () => {
        const strategy = new OrderLevelTaxCalculationStrategy();

        it('rounds tax on grouped net subtotal rather than per line', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [
                    { listPrice: 102, taxCategory: taxCategoryStandard, quantity: 1 },
                    { listPrice: 215, taxCategory: taxCategoryStandard, quantity: 1 },
                ],
            });
            order.lines[0].taxLines = rates([{ taxRate: 21, description: 'VAT' }]);
            order.lines[1].taxLines = rates([{ taxRate: 21, description: 'VAT' }]);

            const defaultStrategy = new DefaultOrderTaxCalculationStrategy();
            const defaultTotals = totalsOf(defaultStrategy, order);
            const defaultTaxSummary = summaryOf(defaultStrategy, order);
            const orderLevelTotals = totalsOf(strategy, order);
            const orderLevelTaxSummary = summaryOf(strategy, order);

            // Both strategies agree on subTotal (net)
            expect(defaultTotals.subTotal).toBe(317);
            expect(orderLevelTotals.subTotal).toBe(317);

            // But subTotalWithTax differs due to rounding
            expect(defaultTotals.subTotalWithTax).toBe(383); // 123 + 260
            expect(orderLevelTotals.subTotalWithTax).toBe(384); // 317 + 67

            // Tax summary reflects the difference
            expect(defaultTaxSummary).toEqual([
                { description: 'VAT', taxRate: 21, taxBase: 317, taxTotal: 66 },
            ]);
            expect(orderLevelTaxSummary).toEqual([
                { description: 'VAT', taxRate: 21, taxBase: 317, taxTotal: 67 },
            ]);
        });

        it('handles multiple tax rates', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [
                    { listPrice: 102, taxCategory: taxCategoryStandard, quantity: 1 },
                    { listPrice: 215, taxCategory: taxCategoryStandard, quantity: 1 },
                    { listPrice: 500, taxCategory: taxCategoryStandard, quantity: 1 },
                ],
            });
            order.lines[0].taxLines = rates([{ taxRate: 21, description: 'Standard VAT' }]);
            order.lines[1].taxLines = rates([{ taxRate: 21, description: 'Standard VAT' }]);
            order.lines[2].taxLines = rates([{ taxRate: 9, description: 'Reduced VAT' }]);

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);

            expect(totals.subTotal).toBe(817);
            expect(taxSummary).toEqual([
                {
                    description: 'Standard VAT',
                    taxRate: 21,
                    taxBase: 317,
                    taxTotal: Math.round(317 * 0.21), // 67
                },
                {
                    description: 'Reduced VAT',
                    taxRate: 9,
                    taxBase: 500,
                    taxTotal: Math.round(500 * 0.09), // 45
                },
            ]);
            expect(totals.subTotalWithTax).toBe(817 + 67 + 45);
        });

        it('handles zero-rate items', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [{ listPrice: 300, taxCategory: taxCategoryStandard, quantity: 2 }],
            });
            order.lines[0].taxLines = rates([{ taxRate: 0, description: 'zero-rate' }]);

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);

            expect(totals.subTotal).toBe(600);
            expect(totals.subTotalWithTax).toBe(600);
            expect(taxSummary).toEqual([{ description: 'zero-rate', taxRate: 0, taxBase: 600, taxTotal: 0 }]);
        });

        it('handles surcharges with multiple tax lines', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [{ listPrice: 300, taxCategory: taxCategoryStandard, quantity: 2 }],
                surcharges: [
                    new Surcharge({
                        description: 'Special',
                        listPrice: 400,
                        listPriceIncludesTax: false,
                        taxLines: [
                            { description: 'tax 50', taxRate: 50 },
                            { description: 'tax 20', taxRate: 20 },
                        ],
                        sku: 'special',
                    }),
                ],
            });
            order.lines[0].taxLines = rates([{ taxRate: 5, description: 'tax a' }]);

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);

            // The subTotal is the lines only. Surcharges are in Order.surchargeTotal.
            expect(totals.subTotal).toBe(600);
            expect(taxSummary).toHaveLength(3);
            expect(taxSummary).toEqual(
                expect.arrayContaining([
                    { description: 'tax a', taxRate: 5, taxBase: 600, taxTotal: 30 },
                    { description: 'tax 50', taxRate: 50, taxBase: 400, taxTotal: 200 },
                    { description: 'tax 20', taxRate: 20, taxBase: 400, taxTotal: 80 },
                ]),
            );
            // Total tax = 30 + 200 + 80 = 310
            expect(totals.subTotalWithTax).toBe(630);
        });

        it('handles shipping lines', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [{ listPrice: 300, taxCategory: taxCategoryStandard, quantity: 2 }],
            });
            order.lines[0].taxLines = rates([{ taxRate: 5, description: 'tax a' }]);
            order.shippingLines = [
                new ShippingLine({
                    listPrice: 500,
                    listPriceIncludesTax: false,
                    adjustments: [],
                    taxLines: [{ taxRate: 20, description: 'shipping tax' }],
                }),
            ];

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);

            expect(totals.subTotal).toBe(600);
            expect(totals.shipping).toBe(500);
            expect(totals.shippingWithTax).toBe(600);
            expect(taxSummary).toHaveLength(2);
            expect(taxSummary).toEqual(
                expect.arrayContaining([
                    { description: 'tax a', taxRate: 5, taxBase: 600, taxTotal: 30 },
                    { description: 'shipping tax', taxRate: 20, taxBase: 500, taxTotal: 100 },
                ]),
            );
        });

        it('groups multiple shipping lines by rate', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [{ listPrice: 100, taxCategory: taxCategoryStandard, quantity: 1 }],
            });
            order.lines[0].taxLines = rates([{ taxRate: 21, description: 'VAT' }]);
            order.shippingLines = [
                new ShippingLine({
                    listPrice: 102,
                    listPriceIncludesTax: false,
                    adjustments: [],
                    taxLines: [{ taxRate: 21, description: 'VAT' }],
                }),
                new ShippingLine({
                    listPrice: 215,
                    listPriceIncludesTax: false,
                    adjustments: [],
                    taxLines: [{ taxRate: 21, description: 'VAT' }],
                }),
            ];

            const defaultStrategy = new DefaultOrderTaxCalculationStrategy();
            const defaultTotals = totalsOf(defaultStrategy, order);
            const orderLevelTotals = totalsOf(strategy, order);

            // Shipping net totals are the same
            expect(defaultTotals.shipping).toBe(317);
            expect(orderLevelTotals.shipping).toBe(317);

            // But shipping tax may differ due to rounding
            // Default: round(102*0.21) + round(215*0.21) = round(21.42) + round(45.15) = 21 + 45 = 66
            // Order-level: round(317 * 0.21) = round(66.57) = 67
            expect(defaultTotals.shippingWithTax).toBe(317 + 21 + 45); // 383
            expect(orderLevelTotals.shippingWithTax).toBe(317 + 67); // 384
        });

        it('merges same tax rate on items and shipping with consistent rounding', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [
                    { listPrice: 102, taxCategory: taxCategoryStandard, quantity: 1 },
                    { listPrice: 215, taxCategory: taxCategoryStandard, quantity: 1 },
                ],
            });
            order.lines[0].taxLines = rates([{ taxRate: 21, description: 'VAT' }]);
            order.lines[1].taxLines = rates([{ taxRate: 21, description: 'VAT' }]);
            order.shippingLines = [
                new ShippingLine({
                    listPrice: 500,
                    listPriceIncludesTax: false,
                    adjustments: [],
                    taxLines: [{ taxRate: 21, description: 'VAT' }],
                }),
            ];

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);

            // Items: round(317 * 0.21) = round(66.57) = 67
            // Shipping: round(500 * 0.21) = round(105) = 105
            expect(totals.subTotal).toBe(317);
            expect(totals.subTotalWithTax).toBe(384);
            expect(totals.shipping).toBe(500);
            expect(totals.shippingWithTax).toBe(605);

            // Tax summary should merge into one entry with tax = 67 + 105 = 172
            // (not re-rounded from combined netBase: round(817 * 0.21) = round(171.57) = 172)
            expect(taxSummary).toEqual([{ description: 'VAT', taxRate: 21, taxBase: 817, taxTotal: 172 }]);

            // Verify taxTotal matches the sum of item tax + shipping tax from totals
            const totalTaxFromTotals =
                totals.subTotalWithTax - totals.subTotal + (totals.shippingWithTax - totals.shipping);
            expect(taxSummary[0].taxTotal).toBe(totalTaxFromTotals);
        });

        it('handles prices-include-tax mode', () => {
            const ctx = createRequestContext({ pricesIncludeTax: true });
            const order = createOrder({
                ctx,
                lines: [
                    { listPrice: 123, taxCategory: taxCategoryStandard, quantity: 1 },
                    { listPrice: 260, taxCategory: taxCategoryStandard, quantity: 1 },
                ],
            });
            order.lines[0].taxLines = rates([{ taxRate: 21, description: 'VAT' }]);
            order.lines[1].taxLines = rates([{ taxRate: 21, description: 'VAT' }]);

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);

            // The lines keep their gross prices (123 + 260), and the net takes the group-rounded
            // tax, 21% of the net 316.53 rounded once.
            expect(totals.subTotal).toBe(316);
            expect(totals.subTotalWithTax).toBe(383);
            expect(taxSummary).toEqual([{ description: 'VAT', taxRate: 21, taxBase: 317, taxTotal: 67 }]);
        });

        it('handles lines with no taxLines gracefully', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [{ listPrice: 100, taxCategory: taxCategoryStandard, quantity: 1 }],
            });
            order.lines[0].taxLines = rates([]);
            order.shippingLines = [
                new ShippingLine({
                    shippingMethodId: '1',
                }),
            ];

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);
            expect(totals.subTotal).toBe(100);
            expect(taxSummary).toEqual([]);
        });

        // OSS-1507
        it('adds absolute tax amounts to the group without rounding them again', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [
                    { listPrice: 398975, taxCategory: taxCategoryStandard, quantity: 1 },
                    { listPrice: 102, taxCategory: taxCategoryStandard, quantity: 1 },
                ],
            });
            order.lines[0].taxLines = rates([
                { taxRate: 5, description: 'VAT', amount: 19950, taxBase: 398975 } as any,
            ]);
            order.lines[1].taxLines = rates([{ taxRate: 5, description: 'VAT' }]);

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);

            // The totals during a pricing run come from the rates: 5% of 399077, rounded once.
            expect(totals.subTotal).toBe(399077);
            expect(totals.subTotalWithTax).toBe(399077 + 19954);
            // The summary adds 19950 from the amount, plus 5% of 102 = 5.1, rounded once for the group.
            expect(taxSummary).toEqual([
                { description: 'VAT', taxRate: 5, taxBase: 399077, taxTotal: 19955 },
            ]);
        });

        it('derives the undiscounted shipping price from the rate when shipping is free', () => {
            const shippingLine = new ShippingLine({
                listPrice: 500,
                listPriceIncludesTax: false,
                adjustments: [
                    {
                        adjustmentSource: 'PROMOTION:1',
                        type: AdjustmentType.PROMOTION,
                        description: 'free shipping',
                        amount: -500,
                        data: {},
                    },
                ],
                taxLines: [{ description: 'VAT', taxRate: 20, amount: 0, taxBase: 0 } as any],
            });
            defineLivePrices({ shippingLines: [shippingLine] } as unknown as Order);

            expect(shippingLine.discountedPriceWithTax).toBe(0);
            expect(shippingLine.priceWithTax).toBe(600);
        });

        it('takes the shipping totals from the rates, not from tax amounts', () => {
            const ctx = createRequestContext({ pricesIncludeTax: false });
            const order = createOrder({
                ctx,
                lines: [],
                surcharges: [
                    new Surcharge({
                        description: 'Handling',
                        listPrice: 1000,
                        listPriceIncludesTax: false,
                        taxLines: [{ description: 'VAT', taxRate: 20, amount: 205, taxBase: 1000 } as any],
                        sku: 'handling',
                    }),
                ],
            });
            order.shippingLines = [
                new ShippingLine({
                    listPrice: 500,
                    listPriceIncludesTax: false,
                    adjustments: [],
                    taxLines: [{ description: 'VAT', taxRate: 20, amount: 99, taxBase: 500 } as any],
                }),
            ];

            const totals = totalsOf(strategy, order);

            // The subTotal is the lines only. The surcharge keeps its absolute tax amount.
            expect(totals.subTotalWithTax).toBe(0);
            expect(order.surcharges[0].priceWithTax).toBe(1205);
            // Tax amounts come from calculateOrderTaxLines() at the end of a pricing run, so the
            // totals during the run are taxed at the rate: 20% of 500.
            expect(totals.shippingWithTax).toBe(600);
        });

        it('returns zeroed totals and an empty summary when order relations are undefined', () => {
            // Undefined `lines`, `surcharges` and `shippingLines` exercise the `?? []`
            // fallbacks inside `groupOrder` and `groupRoundedTax`.
            const order = new Order({});

            const totals = totalsOf(strategy, order);
            const taxSummary = summaryOf(strategy, order);

            expect(totals).toEqual({ subTotal: 0, subTotalWithTax: 0, shipping: 0, shippingWithTax: 0 });
            expect(taxSummary).toEqual([]);
        });
    });
});
