import { Adjustment, AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it } from 'vitest';

import { StoredTaxLine } from '../../common/tax-utils';
import { ensureConfigLoaded } from '../../config/config-helpers';
import type { CancellationLine } from '../order-line-reference/cancellation-line.entity';

import { OrderLine } from './order-line.entity';

describe('OrderLine entity', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    const distributedOrderPromotionAdjustment: Adjustment = {
        adjustmentSource: 'PROMOTION:1',
        type: AdjustmentType.DISTRIBUTED_ORDER_PROMOTION,
        description: 'half price',
        amount: -500,
        data: {},
    };

    const itemPromotionAdjustment: Adjustment = {
        adjustmentSource: 'PROMOTION:2',
        type: AdjustmentType.PROMOTION,
        description: '40% off',
        amount: -400,
        data: {},
    };

    it('keeps a cent-denominated quote when the unit price is between cents', () => {
        const line = new OrderLine({
            quotedLinePrice: 2470,
            quotedQuantity: 20,
            quantity: 20,
            listPrice: 124,
            listPriceIncludesTax: true,
            taxLines: [],
            adjustments: [],
        });
        expect(line.unitPriceWithTax).toBe(124);
        expect(line.linePriceWithTax).toBe(2470);
    });

    it('refunds the difference between the paid and retained quantities at a rounding tie', () => {
        const line = new OrderLine({
            quotedLinePrice: 19190,
            cancellationLines: [{ quantity: 1, price: 959, priceWithTax: 959, createdAt: new Date(0) }],
            quotedQuantity: 20,
            quantity: 20,
            listPrice: 960,
            listPriceIncludesTax: true,
            taxLines: [],
            adjustments: [],
        });
        line.setQuantityRescalingAdjustments(19);
        expect(line.linePriceWithTax).toBe(18231);
        expect(line.getRefundAmountForUnits(1, 0)).toBe(959);
        expect(line.getRefundAmountForUnits(19, 1)).toBe(18231);
    });

    it('applies tax and discounts to the remaining quoted units', () => {
        const line = new OrderLine({
            quotedLinePrice: 19190,
            quotedQuantity: 20,
            quantity: 20,
            orderPlacedQuantity: 20,
            listPrice: 960,
            listPriceIncludesTax: false,
            taxLines: [{ description: 'VAT', taxRate: 20 }],
            adjustments: [{ ...itemPromotionAdjustment, amount: -1919 }],
        });
        expect(line.linePriceWithTax).toBe(23028);
        expect(line.discountedLinePrice).toBe(17271);
        expect(line.proratedLinePriceWithTax).toBe(20725);
        expect(line.getRefundAmountForUnits(20, 0)).toBe(20725);
        line.setQuantityRescalingAdjustments(7);
        line.setQuantityRescalingAdjustments(0);
        expect(line.proratedLinePriceWithTax).toBe(0);
        expect(line.getRefundAmountForUnits(1, 0)).toBe(1151);
    });

    it('does not report a negative total when a full quoted discount is rescaled', () => {
        const line = new OrderLine({
            quotedLinePrice: 101,
            quotedQuantity: 20,
            quantity: 20,
            listPrice: 5,
            listPriceIncludesTax: false,
            taxLines: [{ description: 'VAT', taxRate: 20 }],
            adjustments: [{ ...itemPromotionAdjustment, amount: -101 }],
        });
        line.setQuantityRescalingAdjustments(11);
        expect(line.discountedLinePrice).toBe(0);
        expect(line.discountedLinePriceWithTax).toBe(0);
    });

    describe('discounts', () => {
        function createOrderLine(
            quantity: number,
            orderPlacedQuantity: number,
            adjustments: Adjustment[] = [distributedOrderPromotionAdjustment],
        ): OrderLine {
            return new OrderLine({
                quantity,
                orderPlacedQuantity,
                listPrice: 1000,
                listPriceIncludesTax: true,
                taxLines: [{ description: 'vat', taxRate: 20 }],
                adjustments,
            });
        }

        it('prorates the adjustment over the placed quantity', () => {
            const line = createOrderLine(2, 2);

            expect(line.discounts[0].amountWithTax).toBe(-500);
        });

        // #5097 — a line added by an OrderModification keeps an orderPlacedQuantity of 0, so
        // cancelling it left both quantities at 0 and the division produced NaN.
        it('is zero for a cancelled line which was added after the order was placed', () => {
            const line = createOrderLine(0, 0);

            expect(line.discounts[0].amount).toBe(0);
            expect(line.discounts[0].amountWithTax).toBe(0);
        });

        // #5127 — a PROMOTION adjustment's stored amount is already scaled to the current
        // quantity, unlike DISTRIBUTED_ORDER_PROMOTION, so it must not be divided again by
        // orderPlacedQuantity.
        it('does not re-divide a PROMOTION adjustment by orderPlacedQuantity', () => {
            const line = createOrderLine(2, 20, [itemPromotionAdjustment]);

            expect(line.discounts[0].amountWithTax).toBe(-400);
        });

        it('applies each adjustment type on its own basis when both are present', () => {
            const line = createOrderLine(2, 20, [
                distributedOrderPromotionAdjustment,
                itemPromotionAdjustment,
            ]);

            const distributed = line.discounts.find(d => d.adjustmentSource === 'PROMOTION:1');
            const item = line.discounts.find(d => d.adjustmentSource === 'PROMOTION:2');
            expect(distributed?.amountWithTax).toBe(-50);
            expect(item?.amountWithTax).toBe(-400);
        });

        it('is zero, not NaN, for a PROMOTION adjustment on a fully-cancelled line', () => {
            const line = createOrderLine(0, 20, [itemPromotionAdjustment]);

            expect(line.discounts[0].amount).toBe(0);
            expect(line.discounts[0].amountWithTax).toBe(0);
        });
    });

    describe('setQuantityRescalingAdjustments()', () => {
        function createOrderLine(quantity: number, adjustments: Adjustment[]): OrderLine {
            return new OrderLine({
                quantity,
                orderPlacedQuantity: quantity,
                listPrice: 2975,
                listPriceIncludesTax: true,
                taxLines: [{ description: 'vat', taxRate: 20 }],
                adjustments,
            });
        }

        it('scales PROMOTION adjustments to the new quantity', () => {
            const line = createOrderLine(20, [
                { ...itemPromotionAdjustment, amount: -29750 },
                { ...distributedOrderPromotionAdjustment, amount: -500 },
            ]);

            line.setQuantityRescalingAdjustments(2);

            expect(line.quantity).toBe(2);
            expect(line.adjustments.find(a => a.type === AdjustmentType.PROMOTION)?.amount).toBe(-2975);
            expect(
                line.adjustments.find(a => a.type === AdjustmentType.DISTRIBUTED_ORDER_PROMOTION)?.amount,
            ).toBe(-500);
        });

        // A fully cancelled line reads as zero-discount either way, so zeroing the stored amounts
        // would only destroy the record of the discount that had applied.
        it('leaves the adjustments intact when the line is fully cancelled', () => {
            const line = createOrderLine(20, [{ ...itemPromotionAdjustment, amount: -29750 }]);

            line.setQuantityRescalingAdjustments(0);

            expect(line.quantity).toBe(0);
            expect(line.adjustments[0].amount).toBe(-29750);
        });
    });

    // OSS-1507: absolute tax amounts from a TaxLineCalculationStrategy
    describe('absolute tax amounts', () => {
        function lineWithTaxAmount(listPriceIncludesTax: boolean) {
            return new OrderLine({
                quantity: 3,
                orderPlacedQuantity: 3,
                listPrice: listPriceIncludesTax ? 1200 : 1000,
                listPriceIncludesTax,
                // The rate alone would give 600 (net) or 600 (gross) of tax.
                taxLines: [
                    {
                        description: 'VAT',
                        taxRate: 20,
                        amount: listPriceIncludesTax ? 599 : 605,
                        taxBase: 3600 - (listPriceIncludesTax ? 0 : 600),
                    } as any,
                ],
                adjustments: [],
            });
        }

        it('adds the amount to a net line total instead of deriving the tax from the rate', () => {
            const line = lineWithTaxAmount(false);
            expect(line.proratedLinePrice).toBe(3000);
            expect(line.proratedLinePriceWithTax).toBe(3605);
            expect(line.proratedLineTax).toBe(605);
            expect(line.linePriceWithTax).toBe(3605);
            expect(line.unitPriceWithTax).toBe(1202);
            expect(line.taxRate).toBe(20);
        });

        it('subtracts the amount from a gross line total', () => {
            const line = lineWithTaxAmount(true);
            expect(line.proratedLinePriceWithTax).toBe(3600);
            expect(line.proratedLinePrice).toBe(3001);
            expect(line.proratedLineTax).toBe(599);
        });

        it('gives the remaining units their share of the amount after a partial cancellation', () => {
            const line = lineWithTaxAmount(false);
            line.setQuantityRescalingAdjustments(2);
            expect(line.proratedLinePrice).toBe(2000);
            // 605 * 2000 / 3000 = 403.33
            expect(line.proratedLineTax).toBe(403);
        });

        it('converts discounts with the share of the amount', () => {
            const line = lineWithTaxAmount(false);
            line.adjustments = [{ ...itemPromotionAdjustment, amount: -300 }];
            expect(line.discounts[0].amount).toBe(-300);
            // -300 * (1 + 605 / 3000) = -360.5
            expect(line.discounts[0].amountWithTax).toBe(-360);
        });

        it('rewrites the stored amount for the remaining units after a partial cancellation', () => {
            const line = lineWithTaxAmount(false);
            line.setQuantityRescalingAdjustments(2);
            expect(line.taxLines[0]).toMatchObject({ amount: 403, taxBase: 2000 });
            expect(line.proratedLineTax).toBe(403);
        });

        it('refunds units of a line with a tax amount so that the refunds add up to what was paid', () => {
            // 3 units at 1,299.00 net with 779.41 tax cost 4,676.41, but 3 × the unit price with
            // tax of 1,558.80 is 4,676.40.
            const line = new OrderLine({
                quantity: 3,
                orderPlacedQuantity: 3,
                listPrice: 129900,
                listPriceIncludesTax: false,
                taxLines: [{ description: 'VAT', taxRate: 20, amount: 77941, taxBase: 389700 } as any],
                adjustments: [],
                cancellationLines: [],
            });
            expect(line.proratedLinePriceWithTax).toBe(467641);
            const refunds = [0, 1, 2].map(refunded => line.getRefundAmountForUnits(1, refunded));
            expect(refunds.reduce((sum, refund) => sum + refund, 0)).toBe(467641);
        });

        // An `amount` key stored by a custom strategy before v3.9 has no `taxBase`.
        it('derives the tax from the rate when an amount has no recorded taxable total', () => {
            const line = new OrderLine({
                quantity: 1,
                listPrice: 398975,
                listPriceIncludesTax: false,
                taxLines: [{ description: 'VAT', taxRate: 5, amount: 19950 }],
                adjustments: [],
            });
            expect(line.proratedLineTax).toBe(19949);
        });

        // A zero taxable total says nothing about the tax of the line's other prices.
        it('derives the other prices from the rate when the amount is on a zero total', () => {
            const line = new OrderLine({
                quantity: 1,
                orderPlacedQuantity: 1,
                listPrice: 50000,
                listPriceIncludesTax: false,
                taxLines: [{ description: 'VAT', taxRate: 5, amount: 0, taxBase: 0 } as any],
                adjustments: [{ ...itemPromotionAdjustment, amount: -50000 }],
            });
            expect(line.proratedLinePriceWithTax).toBe(0);
            expect(line.unitPriceWithTax).toBe(52500);
            expect(line.linePriceWithTax).toBe(52500);
            expect(line.discounts[0].amountWithTax).toBe(-52500);
        });

        it('derives the unit price with tax from the rate after a full cancellation', () => {
            const line = lineWithTaxAmount(false);
            line.setQuantityRescalingAdjustments(0);
            expect(line.taxLines[0]).toMatchObject({ amount: 0, taxBase: 0 });
            expect(line.unitPriceWithTax).toBe(1200);
        });

        it('derives the tax from the rate when the tax lines have no amount', () => {
            const line = new OrderLine({
                quantity: 3,
                listPrice: 1000,
                listPriceIncludesTax: false,
                taxLines: [{ description: 'VAT', taxRate: 20 }],
                adjustments: [],
            });
            expect(line.proratedLinePriceWithTax).toBe(3600);
        });
    });

    describe('refunds', () => {
        function recordCancellation(line: OrderLine, quantity: number) {
            line.cancellationLines = [
                ...line.cancellationLines,
                {
                    quantity,
                    ...line.removeCancelledUnits(quantity),
                    createdAt: new Date(line.cancellationLines.length),
                } as CancellationLine,
            ];
        }

        function vatAmount(amount: number, taxBase: number): StoredTaxLine {
            return { description: 'VAT', taxRate: 20, amount, taxBase };
        }

        function quotedLineWithTaxAmount(quotedLinePrice: number, taxAmount: number): OrderLine {
            return new OrderLine({
                quotedLinePrice,
                quotedQuantity: 20,
                quantity: 20,
                orderPlacedQuantity: 20,
                listPrice: 124,
                listPriceIncludesTax: false,
                taxLines: [vatAmount(taxAmount, quotedLinePrice)],
                adjustments: [],
                cancellationLines: [],
            });
        }

        describe('a line priced exactly', () => {
            it('refunds units before their cancellation for the value the cancellation records', () => {
                const line = quotedLineWithTaxAmount(2470, 494);
                expect(line.proratedLinePriceWithTax).toBe(2964);

                expect(line.getRefundAmountForUnits(5, 0)).toBe(740);
                recordCancellation(line, 5);
                expect(line.cancellationLines[0]).toMatchObject({ price: 617, priceWithTax: 740 });
                expect(line.getRefundAmountForUnits(15, 5)).toBe(2224);
            });

            it('refunds units before their cancellation so that the refunds add up to what was paid', () => {
                const line = quotedLineWithTaxAmount(2471, 495);
                expect(line.proratedLinePriceWithTax).toBe(2966);

                const first = line.getRefundAmountForUnits(5, 0);
                recordCancellation(line, 5);
                const second = line.getRefundAmountForUnits(15, 5);

                expect([first, second]).toEqual([742, 2224]);
                expect(first + second).toBe(2966);
            });

            it('refunds the same amounts when the units are cancelled before the refund', () => {
                const line = quotedLineWithTaxAmount(2471, 495);
                recordCancellation(line, 5);

                expect(line.cancellationLines[0].priceWithTax).toBe(742);
                expect(line.getRefundAmountForUnits(5, 0)).toBe(742);
                expect(line.getRefundAmountForUnits(15, 5)).toBe(2224);
            });

            it('adds up successive refunds of remaining units to what was paid', () => {
                const line = quotedLineWithTaxAmount(2471, 495);

                expect([
                    line.getRefundAmountForUnits(2, 0),
                    line.getRefundAmountForUnits(3, 2),
                    line.getRefundAmountForUnits(15, 5),
                ]).toEqual([296, 446, 2224]);
            });

            it('refunds one cent more than was paid when 5 units are refunded and then 3 cancelled', () => {
                const line = quotedLineWithTaxAmount(2003, 402);
                expect(line.proratedLinePriceWithTax).toBe(2405);

                const first = line.getRefundAmountForUnits(5, 0);
                recordCancellation(line, 3);
                const second = line.getRefundAmountForUnits(15, 5);

                expect([first, second]).toEqual([602, 1804]);
                expect(first + second).toBe(2406);
            });

            it('refunds one cent less than was paid when 5 units are refunded and then 8 cancelled', () => {
                const line = quotedLineWithTaxAmount(2002, 400);
                expect(line.proratedLinePriceWithTax).toBe(2402);

                const first = line.getRefundAmountForUnits(5, 0);
                recordCancellation(line, 8);
                const second = line.getRefundAmountForUnits(15, 5);

                expect([first, second]).toEqual([600, 1801]);
                expect(first + second).toBe(2401);
            });

            it('refunds a cancellation without a pricedExactly value at its recorded value', () => {
                const line = quotedLineWithTaxAmount(2471, 495);
                recordCancellation(line, 5);
                line.cancellationLines[0].pricedExactly = null;

                expect(line.getRefundAmountForUnits(5, 0)).toBe(742);
                expect(line.getRefundAmountForUnits(15, 5)).toBe(2224);
            });

            describe('with two promotions', () => {
                function quotedLineWithPromotions(promotionAmount: number): OrderLine {
                    return new OrderLine({
                        quotedLinePrice: 24710,
                        quotedQuantity: 20,
                        quantity: 20,
                        orderPlacedQuantity: 20,
                        listPrice: 1236,
                        listPriceIncludesTax: false,
                        taxLines: [{ description: 'VAT', taxRate: 20 }],
                        adjustments: [
                            {
                                ...itemPromotionAdjustment,
                                adjustmentSource: 'PROMOTION:2',
                                amount: promotionAmount,
                            },
                            {
                                ...itemPromotionAdjustment,
                                adjustmentSource: 'PROMOTION:3',
                                amount: promotionAmount,
                            },
                        ],
                        cancellationLines: [],
                    });
                }

                it('refunds three cents less than was paid when 5 units are refunded and then 3 cancelled', () => {
                    const line = quotedLineWithPromotions(-102);
                    expect(line.proratedLinePriceWithTax).toBe(29407);

                    const first = line.getRefundAmountForUnits(5, 0);
                    recordCancellation(line, 3);
                    const second = line.getRefundAmountForUnits(15, 5);

                    expect([first, second]).toEqual([7350, 22054]);
                    expect(first + second).toBe(29404);
                });

                it('refunds two cents more than was paid when 5 units are refunded and then 3 cancelled', () => {
                    const line = quotedLineWithPromotions(-117);
                    expect(line.proratedLinePriceWithTax).toBe(29371);

                    const first = line.getRefundAmountForUnits(5, 0);
                    recordCancellation(line, 3);
                    const second = line.getRefundAmountForUnits(15, 5);

                    expect([first, second]).toEqual([7343, 22030]);
                    expect(first + second).toBe(29373);
                });
            });
        });

        describe('a line that is no longer priced exactly', () => {
            function lineThatLostItsQuote(): OrderLine {
                const line = new OrderLine({
                    quotedLinePrice: 2470,
                    quotedQuantity: 20,
                    quantity: 20,
                    orderPlacedQuantity: 20,
                    listPrice: 124,
                    listPriceIncludesTax: false,
                    taxLines: [{ description: 'VAT', taxRate: 20 }],
                    adjustments: [],
                    cancellationLines: [],
                });
                recordCancellation(line, 5);
                line.quotedLinePrice = null;
                line.quotedQuantity = null;
                return line;
            }

            it('refunds the units cancelled while it was priced exactly for their recorded value', () => {
                const line = lineThatLostItsQuote();

                expect(line.cancellationLines[0].priceWithTax).toBe(741);
                expect(line.getRefundAmountForUnits(5, 0)).toBe(741);
            });

            it('refunds the units cancelled after it lost its exact price at the prorated unit price', () => {
                const line = lineThatLostItsQuote();
                recordCancellation(line, 3);

                expect(line.proratedUnitPriceWithTax).toBe(149);
                expect(line.getRefundAmountForUnits(3, 5)).toBe(447);
            });

            it('refunds its remaining units at the prorated unit price', () => {
                const line = lineThatLostItsQuote();

                expect(line.getRefundAmountForUnits(15, 5)).toBe(2235);
            });

            it('refunds the cancelled units first when a refund does not say which units it refunds', () => {
                const line = lineThatLostItsQuote();

                expect(line.getRefundAmountForUnits(3, 0)).toBe(445);
            });

            it.each([[[20]], [[3, 17]], [[5, 15]], [[7, 13]], [[1, 4, 15]]])(
                'refunds the same total for all its units when the refunds are split as %j',
                split => {
                    const line = lineThatLostItsQuote();
                    let refunded = 0;
                    let total = 0;
                    for (const quantity of split) {
                        total += line.getRefundAmountForUnits(quantity, refunded);
                        refunded += quantity;
                    }

                    expect(total).toBe(741 + 15 * 149);
                },
            );

            it('refunds no more than all its units when a refund asks for more units than it has', () => {
                const line = lineThatLostItsQuote();

                expect(line.getRefundAmountForUnits(25, 0)).toBe(741 + 15 * 149);
            });

            it('refunds each cancellation by its own pricedExactly value', () => {
                const line = new OrderLine({
                    quotedLinePrice: 2470,
                    quotedQuantity: 20,
                    quantity: 20,
                    orderPlacedQuantity: 20,
                    listPrice: 124,
                    listPriceIncludesTax: false,
                    taxLines: [{ description: 'VAT', taxRate: 20 }],
                    adjustments: [],
                    cancellationLines: [],
                });
                recordCancellation(line, 5);
                recordCancellation(line, 3);
                line.cancellationLines[1].pricedExactly = null;
                line.quotedLinePrice = null;
                line.quotedQuantity = null;

                expect(line.getRefundAmountForUnits(5, 0)).toBe(741);
                expect(line.getRefundAmountForUnits(3, 5)).toBe(3 * 149);
            });

            it('refunds the units cancelled while it had a gross quote for their recorded value', () => {
                const line = new OrderLine({
                    quotedLinePrice: 2470,
                    quotedQuantity: 20,
                    quantity: 20,
                    orderPlacedQuantity: 20,
                    listPrice: 124,
                    listPriceIncludesTax: true,
                    taxLines: [],
                    adjustments: [],
                    cancellationLines: [],
                });
                recordCancellation(line, 5);
                expect(line.cancellationLines[0]).toMatchObject({ price: 617, priceWithTax: 617 });

                line.quotedLinePrice = null;
                line.quotedQuantity = null;

                expect(line.getRefundAmountForUnits(5, 0)).toBe(617);
            });

            it('refunds the units cancelled while it had tax amounts for their recorded value', () => {
                const line = new OrderLine({
                    quantity: 20,
                    orderPlacedQuantity: 20,
                    listPrice: 124,
                    listPriceIncludesTax: false,
                    taxLines: [vatAmount(496, 2480)],
                    adjustments: [],
                    cancellationLines: [],
                });
                recordCancellation(line, 5);
                expect(line.cancellationLines[0]).toMatchObject({ price: 620, priceWithTax: 744 });

                line.taxLines = [{ description: 'VAT', taxRate: 20 }];

                expect(line.getRefundAmountForUnits(5, 0)).toBe(744);
            });
        });

        describe('a line without a quote or tax amounts', () => {
            function lineWithOrderDiscount(): OrderLine {
                return new OrderLine({
                    quantity: 20,
                    orderPlacedQuantity: 20,
                    listPrice: 124,
                    listPriceIncludesTax: false,
                    taxLines: [{ description: 'VAT', taxRate: 20 }],
                    adjustments: [{ ...distributedOrderPromotionAdjustment, amount: -267 }],
                    cancellationLines: [],
                });
            }

            it.each([false, null])(
                'refunds cancelled units at the prorated unit price when pricedExactly is %s',
                pricedExactly => {
                    const line = lineWithOrderDiscount();
                    recordCancellation(line, 5);
                    line.cancellationLines[0].pricedExactly = pricedExactly;

                    expect(line.cancellationLines[0]).toMatchObject({ price: 553, priceWithTax: 664 });
                    expect(line.getRefundAmountForUnits(5, 0)).toBe(665);
                    expect(line.getRefundAmountForUnits(15, 5)).toBe(1995);
                },
            );

            it('refunds units at the prorated unit price before and after their cancellation', () => {
                const line = lineWithOrderDiscount();

                expect(line.getRefundAmountForUnits(5, 0)).toBe(665);
                recordCancellation(line, 5);
                expect(line.getRefundAmountForUnits(15, 5)).toBe(1995);
            });

            it('refunds without looking at earlier refunds, unlike a line priced exactly', () => {
                const line = lineWithOrderDiscount();
                recordCancellation(line, 5);

                expect(line.refundDependsOnEarlierRefunds()).toBe(false);
                expect(quotedLineWithTaxAmount(2471, 495).refundDependsOnEarlierRefunds()).toBe(true);
            });
        });
    });
});
