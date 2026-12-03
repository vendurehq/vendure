import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { ensureConfigLoaded } from '../../../config/config-helpers';
import { OrderItemPriceCalculationStrategy } from '../../../config/order/order-item-price-calculation-strategy';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { Order } from '../../../entity/order/order.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { createRequestContext } from '../../../testing/order-test-utils';

import { setOrderLinePrices } from './set-order-line-price';

describe('setOrderLinePrices()', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    function entry(quantity: number) {
        const variant = new ProductVariant({ listPrice: 124, listPriceIncludesTax: false });
        return { line: new OrderLine({ quantity, adjustments: [], taxLines: [] }), variant };
    }

    // OSS-1507: an ERP prices the whole document in one request
    it('quotes every line it reprices in a single call', async () => {
        const calculateLinePrices = vi.fn((ctx, order, lines: Array<{ quantity: number }>) =>
            lines.map(({ quantity }) =>
                quantity === 20 ? { price: 2470, priceIncludesTax: false } : undefined,
            ),
        );
        const calculateUnitPrice = vi.fn(() => ({ price: 500, priceIncludesTax: false }));
        const strategy: OrderItemPriceCalculationStrategy = { calculateUnitPrice, calculateLinePrices };
        const entries = [entry(20), entry(3), entry(20)];

        await setOrderLinePrices(
            createRequestContext({ pricesIncludeTax: false }),
            strategy,
            new Order(),
            entries,
        );

        expect(calculateLinePrices).toHaveBeenCalledTimes(1);
        expect(calculateLinePrices.mock.calls[0][2]).toHaveLength(3);
        expect(entries.map(({ line }) => line.quotedLinePrice)).toEqual([2470, null, 2470]);
        expect(entries.map(({ line }) => line.listPrice)).toEqual([124, 500, 124]);
        expect(calculateUnitPrice).toHaveBeenCalledTimes(1);
    });

    it('rejects a result that does not have one entry per line', async () => {
        const strategy: OrderItemPriceCalculationStrategy = {
            calculateUnitPrice: () => ({ price: 500, priceIncludesTax: false }),
            calculateLinePrices: () => [{ price: 2470, priceIncludesTax: false }],
        };

        await expect(
            setOrderLinePrices(createRequestContext({ pricesIncludeTax: false }), strategy, new Order(), [
                entry(20),
                entry(3),
            ]),
        ).rejects.toThrow('one result, or undefined, for each line');
    });

    it('does not quote a fully cancelled line again', async () => {
        const calculateLinePrices = vi.fn(() => []);
        const strategy: OrderItemPriceCalculationStrategy = {
            calculateUnitPrice: () => ({ price: 500, priceIncludesTax: false }),
            calculateLinePrices,
        };
        const cancelled = entry(0);
        cancelled.line.quotedLinePrice = 2470;
        cancelled.line.quotedQuantity = 20;

        await setOrderLinePrices(createRequestContext({ pricesIncludeTax: false }), strategy, new Order(), [
            cancelled,
        ]);

        expect(calculateLinePrices).not.toHaveBeenCalled();
        expect(cancelled.line.quotedLinePrice).toBe(2470);
    });

    describe('the line parts of a quote', () => {
        const ctx = () => createRequestContext({ pricesIncludeTax: false });
        const promotionAdjustment = {
            adjustmentSource: 'PROMOTION:1',
            type: AdjustmentType.PROMOTION,
            description: '10% off',
            amount: -247,
            data: {},
        };
        const erpDiscount = {
            adjustmentSource: 'erp:ZGRP',
            type: AdjustmentType.PROMOTION,
            description: 'Group scale',
            amount: -100,
        };
        const erpCharge = { adjustmentSource: 'erp:HM00', description: 'Freight', amount: 50 };
        const quoting = (result: any): OrderItemPriceCalculationStrategy => ({
            calculateUnitPrice: () => ({ price: 500, priceIncludesTax: false }),
            calculateLinePrices: (c, o, lines) => lines.map(() => result),
        });

        it('stores the discounts and charges of a quote, keeping the promotion adjustments', async () => {
            const e = entry(20);
            e.line.adjustments = [promotionAdjustment, { ...erpDiscount, amount: -90, data: {} }];
            const deposit = {
                adjustmentSource: 'erp:DEPO',
                description: 'Deposit',
                amount: 150,
                taxLines: [{ description: 'Deposit tax', taxRate: 0 }],
            };

            await setOrderLinePrices(
                ctx(),
                quoting({
                    price: 2470,
                    priceIncludesTax: false,
                    adjustments: [erpDiscount],
                    charges: [erpCharge, deposit],
                }),
                new Order(),
                [e],
            );

            expect(e.line.adjustments).toEqual([promotionAdjustment, { ...erpDiscount, data: {} }]);
            expect(e.line.charges).toEqual([
                { ...erpCharge, amountWithTax: 50 },
                { ...deposit, amountWithTax: 150, taxLines: [{ ...deposit.taxLines[0], amount: 0 }] },
            ]);
        });

        it('removes the parts of the previous answer when a line is priced without a quote', async () => {
            const e = entry(3);
            e.line.adjustments = [promotionAdjustment, { ...erpDiscount, data: {} }];
            e.line.charges = [{ ...erpCharge, amountWithTax: 60 }];

            await setOrderLinePrices(ctx(), quoting(undefined), new Order(), [e]);

            expect(e.line.adjustments).toEqual([promotionAdjustment]);
            expect(e.line.charges).toEqual([]);
        });

        it('leaves the parts alone when the strategy has no calculateLinePrices', async () => {
            const e = entry(3);
            e.line.charges = [{ ...erpCharge, amountWithTax: 60 }];
            const strategy: OrderItemPriceCalculationStrategy = {
                calculateUnitPrice: () => ({ price: 500, priceIncludesTax: false }),
            };

            await setOrderLinePrices(ctx(), strategy, new Order(), [e]);

            expect(e.line.charges).toEqual([{ ...erpCharge, amountWithTax: 60 }]);
        });

        // Review of the OSS-1825 change: an unchanged line of a placed order keeps its paid tax
        it('keeps the stored values of a part the quote returns unchanged', async () => {
            const deposit = {
                adjustmentSource: 'erp:DEPO',
                description: 'Deposit',
                amount: 100,
                taxLines: [{ description: 'Deposit tax', taxRate: 7 }],
            };
            const paidDeposit = {
                ...deposit,
                amountWithTax: 107,
                taxLines: [{ ...deposit.taxLines[0], amount: 7 }],
            };
            const paidDiscount = { ...erpDiscount, amountWithTax: -120, data: {} };
            const e = entry(20);
            e.line.adjustments = [paidDiscount];
            e.line.charges = [paidDeposit];

            await setOrderLinePrices(
                ctx(),
                quoting({
                    price: 2470,
                    priceIncludesTax: false,
                    adjustments: [erpDiscount],
                    charges: [deposit],
                }),
                new Order(),
                [e],
            );
            expect(e.line.adjustments).toEqual([paidDiscount]);
            expect(e.line.charges).toEqual([paidDeposit]);

            await setOrderLinePrices(
                ctx(),
                quoting({
                    price: 2470,
                    priceIncludesTax: false,
                    adjustments: [{ ...erpDiscount, amount: -110 }],
                    charges: [{ ...deposit, amount: 120 }],
                }),
                new Order(),
                [e],
            );
            expect(e.line.adjustments).toEqual([{ ...erpDiscount, amount: -110, data: {} }]);
            expect(e.line.charges).toEqual([
                {
                    ...deposit,
                    amount: 120,
                    amountWithTax: 120,
                    taxLines: [{ ...deposit.taxLines[0], amount: 0 }],
                },
            ]);
        });

        it.each([
            [{ adjustments: [{ ...erpDiscount, adjustmentSource: 'PROMOTION:7' }] }, "a promotion's source"],
            [{ adjustments: [{ ...erpDiscount, type: AdjustmentType.OTHER }] }, 'of type PROMOTION or'],
            [{ adjustments: [{ ...erpDiscount, amount: 10 }] }, 'zero or negative integer adjustments'],
            [{ adjustments: [{ ...erpDiscount, amount: -0.5 }] }, 'zero or negative integer adjustments'],
            [{ charges: [{ ...erpCharge, amount: -1 }] }, 'non-negative integer charges'],
            [{ charges: [erpCharge, erpCharge] }, 'more than once'],
        ])('rejects invalid parts %#', async (parts, message) => {
            await expect(
                setOrderLinePrices(
                    ctx(),
                    quoting({ price: 2470, priceIncludesTax: false, ...parts }),
                    new Order(),
                    [entry(20)],
                ),
            ).rejects.toThrow(message);
        });
    });
});
