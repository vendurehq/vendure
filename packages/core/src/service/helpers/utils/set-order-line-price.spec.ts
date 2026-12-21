import { AdjustmentType } from '@vendure/common/lib/generated-types';
import DataLoader from 'dataloader';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { UnpurchasableVariantError } from '../../../common/error/errors';
import { ensureConfigLoaded } from '../../../config/config-helpers';
import { OrderItemPriceCalculationStrategy } from '../../../config/order/order-item-price-calculation-strategy';
import { OrderLineGroup } from '../../../entity/order-line-group/order-line-group.entity';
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

        it.each([
            [{ adjustments: [{ ...erpDiscount, adjustmentSource: 'PROMOTION:7' }] }, "a promotion's source"],
            [{ adjustments: [{ ...erpDiscount, type: AdjustmentType.OTHER }] }, 'of type PROMOTION or'],
            [{ adjustments: [{ ...erpDiscount, amount: 10 }] }, 'zero or negative integer adjustments'],
            [{ adjustments: [{ ...erpDiscount, amount: -0.5 }] }, 'zero or negative integer adjustments'],
            [{ charges: [{ ...erpCharge, amount: -1 }] }, 'positive integer charges'],
            [{ charges: [{ ...erpCharge, amount: 0 }] }, 'positive integer charges'],
            [
                { charges: [{ ...erpCharge, taxLines: [{ description: 'VAT', taxRate: NaN }] }] },
                'non-negative tax rates',
            ],
            [
                { charges: [{ ...erpCharge, taxLines: [{ description: 'VAT', taxRate: -7 }] }] },
                'non-negative tax rates',
            ],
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

    describe('the applied price list', () => {
        const ctx = () => createRequestContext({ pricesIncludeTax: false });
        const baseList = { id: 1, code: 'base-usd' };
        const groupList = { id: 7, code: 'trade' };

        it('records the list of the price, and clears it for a price from no list', async () => {
            const strategy: OrderItemPriceCalculationStrategy = {
                calculateUnitPrice: (c, v, cf, o, quantity) =>
                    quantity === 1
                        ? { price: 500, priceIncludesTax: false, metadata: { appliedPriceList: baseList } }
                        : { price: 100, priceIncludesTax: false, metadata: { priceRule: 'quote' } },
            };
            const entries = [entry(1), entry(2)];
            entries[1].line.appliedPriceList = groupList;

            await setOrderLinePrices(ctx(), strategy, new Order(), entries);

            expect(entries.map(({ line }) => line.appliedPriceList)).toEqual([baseList, null]);
        });

        it('records the list of a quote', async () => {
            const strategy: OrderItemPriceCalculationStrategy = {
                calculateUnitPrice: () => ({ price: 500, priceIncludesTax: false }),
                calculateLinePrices: () => [
                    { price: 2470, priceIncludesTax: false, metadata: { appliedPriceList: groupList } },
                    { price: 2470, priceIncludesTax: false },
                ],
            };
            const entries = [entry(20), entry(20)];
            entries[1].line.appliedPriceList = baseList;

            await setOrderLinePrices(ctx(), strategy, new Order(), entries);

            expect(entries.map(({ line }) => line.appliedPriceList)).toEqual([groupList, null]);
        });

        it('keeps the list of a line that keeps its price', async () => {
            const strategy: OrderItemPriceCalculationStrategy = {
                calculateUnitPrice: () => {
                    throw new UnpurchasableVariantError(1, 'PRICE_ON_REQUEST');
                },
            };
            const existing = entry(1);
            existing.line.listPrice = 500;
            existing.line.appliedPriceList = baseList;

            await setOrderLinePrices(ctx(), strategy, new Order(), [{ ...existing, isNewLine: false }]);

            expect(existing.line.appliedPriceList).toEqual(baseList);
        });

        it('takes the list from the result of the ChangedPriceHandlingStrategy', async () => {
            const strategy: OrderItemPriceCalculationStrategy = {
                calculateUnitPrice: () => ({
                    price: 400,
                    priceIncludesTax: false,
                    metadata: { appliedPriceList: groupList },
                }),
            };
            const latest = entry(1);
            latest.line.initialListPrice = 500;
            latest.line.appliedPriceList = baseList;
            const kept = entry(1);
            kept.line.initialListPrice = 500;
            kept.line.listPrice = 500;
            kept.line.appliedPriceList = baseList;

            await setOrderLinePrices(ctx(), strategy, new Order(), [latest], {
                changedPriceHandling: { handlePriceChange: (c, current) => current },
            });
            await setOrderLinePrices(ctx(), strategy, new Order(), [kept], {
                changedPriceHandling: {
                    handlePriceChange: (c, current, line) => ({
                        price: line.listPrice,
                        priceIncludesTax: line.listPriceIncludesTax,
                        metadata: { appliedPriceList: line.appliedPriceList },
                    }),
                },
            });

            expect(latest.line.appliedPriceList).toEqual(groupList);
            expect(kept.line.listPrice).toBe(500);
            expect(kept.line.appliedPriceList).toEqual(baseList);
        });

        it('stores only the id and code, and rejects a malformed value', async () => {
            const withExtra = {
                calculateUnitPrice: () => ({
                    price: 500,
                    priceIncludesTax: false,
                    metadata: { appliedPriceList: { ...baseList, name: 'Base' } },
                }),
            };
            const malformed = {
                calculateUnitPrice: () => ({
                    price: 500,
                    priceIncludesTax: false,
                    metadata: { appliedPriceList: 'base-usd' },
                }),
            };
            const line = entry(1);

            await setOrderLinePrices(ctx(), withExtra, new Order(), [line]);

            expect(line.line.appliedPriceList).toEqual(baseList);
            await expect(setOrderLinePrices(ctx(), malformed, new Order(), [entry(1)])).rejects.toThrow(
                'must be an object with an id and a code',
            );
        });
    });

    describe('DataLoader batching and error ordering', () => {
        const ctx = () => createRequestContext({ pricesIncludeTax: false });

        it('fans out calculateUnitPrice across own entries and kit groups in a single tick', async () => {
            const batchFn = vi.fn(async (ids: readonly number[]) =>
                ids.map(id => ({ price: id * 100, priceIncludesTax: false })),
            );
            const loader = new DataLoader<number, { price: number; priceIncludesTax: boolean }>(batchFn, {
                cache: false,
            });
            const strategy: OrderItemPriceCalculationStrategy = {
                calculateUnitPrice: (_ctx, variant) => loader.load(Number(variant.id)),
            };

            const own1 = {
                line: new OrderLine({ id: 1, quantity: 1, adjustments: [], taxLines: [] }),
                variant: new ProductVariant({ id: 1, listPrice: 100, listPriceIncludesTax: false }),
            };
            const own2 = {
                line: new OrderLine({ id: 2, quantity: 2, adjustments: [], taxLines: [] }),
                variant: new ProductVariant({ id: 2, listPrice: 200, listPriceIncludesTax: false }),
            };
            const kitVariant = new ProductVariant({ id: 10, listPrice: 1000, listPriceIncludesTax: false });
            const group = new OrderLineGroup({ id: 50, quantity: 1, productVariant: kitVariant });
            const kitComp1 = {
                line: new OrderLine({
                    id: 3,
                    quantity: 1,
                    groupId: 50,
                    groupQuantity: 1,
                    adjustments: [],
                    taxLines: [],
                }),
                variant: new ProductVariant({ id: 3, listPrice: 600, listPriceIncludesTax: false }),
                kit: { group, variant: kitVariant },
            };
            const kitComp2 = {
                line: new OrderLine({
                    id: 4,
                    quantity: 1,
                    groupId: 50,
                    groupQuantity: 1,
                    adjustments: [],
                    taxLines: [],
                }),
                variant: new ProductVariant({ id: 4, listPrice: 400, listPriceIncludesTax: false }),
                kit: { group, variant: kitVariant },
            };

            await setOrderLinePrices(ctx(), strategy, new Order(), [own1, own2, kitComp1, kitComp2]);

            // Own entries (1, 2) and kit (10) all batched in ONE DataLoader call
            expect(batchFn).toHaveBeenCalledTimes(1);
            expect(batchFn.mock.calls[0][0]).toEqual([1, 2, 10]);
            expect(own1.line.listPrice).toBe(100);
            expect(own2.line.listPrice).toBe(200);
            expect(kitComp1.line.listPrice + kitComp2.line.listPrice).toBe(1000);
        });

        it('preserves first-line error ordering and sequential mutation order', async () => {
            const strategy: OrderItemPriceCalculationStrategy = {
                calculateUnitPrice: async (_ctx, variant) => {
                    if (variant.id === 1) {
                        await new Promise(resolve => setTimeout(resolve, 20));
                        throw new UnpurchasableVariantError(1, 'PRICE_ON_REQUEST');
                    }
                    if (variant.id === 2) {
                        // Rejects faster than variant 1, but variant 1 must still win
                        throw new UnpurchasableVariantError(2, 'PRICE_MISSING');
                    }
                    return { price: 500, priceIncludesTax: false };
                },
            };

            const line0 = {
                line: new OrderLine({ id: 0, quantity: 1, adjustments: [], taxLines: [] }),
                variant: new ProductVariant({ id: 0, listPrice: 500, listPriceIncludesTax: false }),
                isNewLine: true,
            };
            const line1 = {
                line: new OrderLine({ id: 1, quantity: 1, adjustments: [], taxLines: [] }),
                variant: new ProductVariant({ id: 1, listPrice: 500, listPriceIncludesTax: false }),
                isNewLine: true,
            };
            const line2 = {
                line: new OrderLine({ id: 2, quantity: 1, adjustments: [], taxLines: [] }),
                variant: new ProductVariant({ id: 2, listPrice: 500, listPriceIncludesTax: false }),
                isNewLine: true,
            };
            const comparisonOrder: number[] = [];

            await expect(
                setOrderLinePrices(ctx(), strategy, new Order(), [line0, line1, line2], {
                    beforePriceComparison: async line => {
                        comparisonOrder.push(Number(line.id));
                    },
                }),
            ).rejects.toMatchObject({
                productVariantId: 1,
                reason: 'PRICE_ON_REQUEST',
            });

            // line0 was applied sequentially before line1's error was thrown
            expect(comparisonOrder).toEqual([0]);
            expect(line0.line.listPrice).toBe(500);
        });
    });
});
