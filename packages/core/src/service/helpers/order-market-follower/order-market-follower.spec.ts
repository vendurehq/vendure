import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { UnpurchasableVariantError } from '../../../common/error/errors';
import { Market } from '../../../entity/market/market.entity';
import { Order } from '../../../entity/order/order.entity';

import { OrderMarketFollower } from './order-market-follower';

describe('OrderMarketFollower.findLinesUnpurchasableIn()', () => {
    const market = { id: 2, storeId: 1 } as Market;
    const targetCtx = { name: 'in the new Market' };

    function setup(
        gatedIds: number[],
        idsWithoutPrice: number[] = [],
        gateReason: 'NOT_IN_MARKET' | 'NOT_IN_SALES_CHANNEL' = 'NOT_IN_MARKET',
    ) {
        const forOrderMarket = vi.fn().mockResolvedValue(targetCtx);
        const findUnpurchasableLine = vi.fn((_ctx, _order, [{ variant }]) =>
            Promise.resolve(
                idsWithoutPrice.includes(variant.id)
                    ? new UnpurchasableVariantError(variant.id, 'PRICE_MISSING')
                    : undefined,
            ),
        );
        const getCatalogGateReason = vi.fn((_ctx, variant: { id: number }) =>
            Promise.resolve(gatedIds.includes(variant.id) ? gateReason : undefined),
        );
        const follower = new OrderMarketFollower(
            {} as any,
            {} as any,
            {} as any,
            {
                getGroupsOfLines: () =>
                    Promise.resolve(new Map([['7', { productVariant: { id: 70 }, quantity: 1 }]])),
                findUnpurchasableLine,
            } as any,
            { forOrderMarket } as any,
            {} as any,
            { getCatalogGateReason } as any,
            {} as any,
        );
        const find = async (lines: Array<{ id: number; variantId: number; groupId?: number }>) => {
            const order = {
                lines: lines.map(({ id, variantId, groupId }) => ({
                    id,
                    quantity: 1,
                    productVariant: { id: variantId },
                    groupId,
                })),
            } as unknown as Order;
            const found = await follower.findLinesUnpurchasableIn({} as RequestContext, order, market);
            return found.map(({ line, error }) => [line.id, error.productVariantId, error.reason]);
        };
        return { find, forOrderMarket, getCatalogGateReason, findUnpurchasableLine };
    }

    it('finds the lines that the assortment leaves out and those without a price', async () => {
        const { find, forOrderMarket, getCatalogGateReason, findUnpurchasableLine } = setup([10], [20]);
        const lines = [
            { id: 1, variantId: 10 },
            { id: 2, variantId: 20 },
            { id: 3, variantId: 30 },
        ];
        expect(await find(lines)).toEqual([
            [1, 10, 'NOT_IN_MARKET'],
            [2, 20, 'PRICE_MISSING'],
        ]);
        expect(forOrderMarket).toHaveBeenCalledTimes(1);
        expect(getCatalogGateReason.mock.calls.every(([ctx]) => ctx === targetCtx)).toBe(true);
        // The price is only checked for the lines in the assortment
        expect(findUnpurchasableLine.mock.calls.map(([ctx, , [{ variant }]]) => [ctx, variant.id])).toEqual([
            [targetCtx, 20],
            [targetCtx, 30],
        ]);
    });

    it('leaves the assortment of the SalesChannel to the check of the Order', async () => {
        const { find } = setup([10], [], 'NOT_IN_SALES_CHANNEL');
        expect(await find([{ id: 1, variantId: 10 }])).toEqual([]);
    });

    it('checks a line of a kit as its kit', async () => {
        const component = { id: 1, variantId: 10, groupId: 7 };
        expect(await setup([70]).find([component])).toEqual([[1, 70, 'NOT_IN_MARKET']]);
        expect(await setup([10]).find([component])).toEqual([]);
    });
});
