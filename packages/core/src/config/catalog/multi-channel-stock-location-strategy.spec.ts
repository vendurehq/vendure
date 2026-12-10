import { GlobalFlag } from '@vendure/common/lib/generated-types';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { Channel } from '../../entity/channel/channel.entity';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { StockLevel } from '../../entity/stock-level/stock-level.entity';
import { StockLocation } from '../../entity/stock-location/stock-location.entity';
import { ensureConfigLoaded } from '../config-helpers';

/**
 * Unit tests for MultiChannelStockLocationStrategy.forAllocation().
 */

const channel1 = new Channel({ id: 1, trackInventory: true, outOfStockThreshold: 0 });

function contextForChannel(channel: Channel): RequestContext {
    return new RequestContext({
        apiType: 'shop',
        channel,
        authorizedAsOwnerOnly: false,
        isAuthorized: true,
        session: {} as any,
    } as any);
}

let ctxChannel1: RequestContext;

const stockLevel = new StockLevel({
    stockLocationId: 1,
    stockOnHand: 100,
    stockAllocated: 0,
    productVariantId: 1,
});

const stockLocation = new StockLocation({ id: 1 });

describe('MultiChannelStockLocationStrategy', () => {
    let strategy: import('./multi-channel-stock-location-strategy').MultiChannelStockLocationStrategy;

    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    beforeEach(async () => {
        ctxChannel1 = contextForChannel(channel1);
        // Dynamic import to avoid vitest circular dependency issue
        const { MultiChannelStockLocationStrategy } =
            await import('./multi-channel-stock-location-strategy.js');
        strategy = new MultiChannelStockLocationStrategy();
        await strategy.init({ get: () => ({}) } as any);
    });

    // GHSA-8ghm-q833-cmgp: only a tracked variant's stock figures decide the allocation, so only
    // a tracked variant's StockLevels are locked.
    describe('forAllocation()', () => {
        function setUpAllocation(trackInventory: GlobalFlag, levels: StockLevel[] = [stockLevel]) {
            const unlockedFind = vi.fn(() => Promise.resolve(levels));
            const lockedRead = vi.fn(() => Promise.resolve(levels));
            (strategy as any).connection = {
                getEntityOrThrow: (_ctx: any, entity: any) =>
                    Promise.resolve(
                        entity === ProductVariant
                            ? new ProductVariant({
                                  id: 1,
                                  trackInventory,
                                  useGlobalOutOfStockThreshold: true,
                              })
                            : stockLocation,
                    ),
                getRepository: () => ({ find: unlockedFind }),
            };
            (strategy as any).stockLevelService = { getLockedStockLevelsForVariant: lockedRead };
            return { unlockedFind, lockedRead };
        }

        const orderLine = new OrderLine({ id: 1, productVariantId: 1 });

        it('reads the StockLevels under a lock for a tracked variant', async () => {
            const { unlockedFind, lockedRead } = setUpAllocation(GlobalFlag.TRUE);

            const result = await strategy.forAllocation(ctxChannel1, [stockLocation], orderLine, 3);

            // The unlocked read decides whether any row is tracked, then the lock is taken.
            expect(unlockedFind).toHaveBeenCalledTimes(1);
            expect(lockedRead).toHaveBeenCalledTimes(1);
            expect(unlockedFind.mock.invocationCallOrder[0]).toBeLessThan(
                lockedRead.mock.invocationCallOrder[0],
            );
            expect(result).toEqual([{ location: stockLocation, quantity: 3, tracked: true }]);
        });

        it('reads the StockLevels without a lock for an untracked variant', async () => {
            const { unlockedFind, lockedRead } = setUpAllocation(GlobalFlag.FALSE);

            const result = await strategy.forAllocation(ctxChannel1, [stockLocation], orderLine, 3);

            expect(lockedRead).not.toHaveBeenCalled();
            expect(unlockedFind).toHaveBeenCalledTimes(1);
            expect(result).toEqual([{ location: stockLocation, quantity: 3, tracked: false }]);
        });

        it('allocates tracked stock first, then the overflow at a StockLevel which does not track inventory', async () => {
            const untrackedLocation = new StockLocation({ id: 2 });
            setUpAllocation(GlobalFlag.TRUE, [
                new StockLevel({
                    id: 1,
                    stockLocationId: 1,
                    productVariantId: 1,
                    stockOnHand: 2,
                    stockAllocated: 0,
                }),
                new StockLevel({
                    id: 2,
                    stockLocationId: 2,
                    productVariantId: 1,
                    stockOnHand: 0,
                    stockAllocated: 0,
                    trackInventory: GlobalFlag.FALSE,
                }),
            ]);

            // The untracked location comes first, but tracked stock is still used before it.
            const result = await strategy.forAllocation(
                ctxChannel1,
                [untrackedLocation, stockLocation],
                orderLine,
                5,
            );

            expect(result).toEqual([
                { location: stockLocation, quantity: 2, tracked: true },
                { location: untrackedLocation, quantity: 3, tracked: false },
            ]);
        });
    });
});
