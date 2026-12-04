import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { BuyerTargetStrategy } from '../../config/catalog/buyer-target-strategy';
import { Buyer } from '../../config/catalog/product-variant-buyer-price-strategy';

import { BuyerTargetService } from './buyer-target.service';

const buyer = (customerId?: number): Buyer => ({
    getCustomerId: () => Promise.resolve(customerId),
    getCustomer: () => Promise.resolve(undefined),
    getCompany: () => Promise.resolve(undefined),
});

function setUp() {
    const group = {
        type: 'customerGroup',
        getTargetIds: vi.fn(async (_ctx, b: Buyer) => ((await b.getCustomerId()) ? [3, 4] : [])),
        hasTarget: vi.fn(() => true),
    } satisfies BuyerTargetStrategy;
    const plugin = {
        type: 'loyaltyTier',
        getTargetIds: vi.fn(() => ['gold']),
        hasTarget: vi.fn(() => false),
    } satisfies BuyerTargetStrategy;
    const configService = { catalogOptions: { buyerTargetStrategies: [group, plugin] } };
    const service = new BuyerTargetService(configService as any, new RequestContextCacheService());
    return { service, group, plugin };
}

describe('BuyerTargetService', () => {
    it('registers the public and the type of each strategy', () => {
        expect(setUp().service.getTargetTypes()).toEqual(['public', 'customerGroup', 'loyaltyTier']);
    });

    it('gives the keys of every strategy, plugin ones included, after the public', async () => {
        const keys = await setUp().service.getTargetKeys(RequestContext.empty(), buyer(1));
        expect(keys).toEqual([
            { type: 'public', targetId: '' },
            { type: 'customerGroup', targetId: '3' },
            { type: 'customerGroup', targetId: '4' },
            { type: 'loyaltyTier', targetId: 'gold' },
        ]);
    });

    it('resolves the keys once for each request and Customer', async () => {
        const { service, group } = setUp();
        const ctx = RequestContext.empty();
        await Promise.all([service.getTargetKeys(ctx, buyer(1)), service.getTargetKeys(ctx, buyer(1))]);
        expect(group.getTargetIds).toHaveBeenCalledTimes(1);
        await service.getTargetKeys(ctx, buyer(2));
        await service.getTargetKeys(RequestContext.empty(), buyer(1));
        expect(group.getTargetIds).toHaveBeenCalledTimes(3);
    });

    it('asks the strategy of the type whether a target exists', async () => {
        const { service, group, plugin } = setUp();
        const ctx = RequestContext.empty();
        const scope = { storeId: 2, sellerId: null };
        expect(await service.hasTarget(ctx, { type: 'customerGroup', targetId: '3' }, scope)).toBe(true);
        expect(group.hasTarget).toHaveBeenCalledWith(ctx, '3', scope);
        expect(await service.hasTarget(ctx, { type: 'loyaltyTier', targetId: 'x' }, scope)).toBe(false);
        expect(plugin.hasTarget).toHaveBeenCalled();
        expect(await service.hasTarget(ctx, { type: 'planet', targetId: '1' }, scope)).toBe(false);
        expect(await service.hasTarget(ctx, { type: 'public', targetId: '' }, scope)).toBe(true);
    });
});
