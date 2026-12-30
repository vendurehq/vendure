import { describe, expect, it, vi } from 'vitest';

import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { Seller } from '../../entity/seller/seller.entity';

import { RequestContext } from './request-context';
import { SellerLoader } from './seller-loader';

describe('SellerLoader', () => {
    const seller = new Seller({ id: 1 });

    function setUp(visibleInAdminApi = true) {
        const loadById = vi.fn(async () => seller);
        const findOne = vi.fn(async () => (visibleInAdminApi ? seller : undefined));
        const loader = new SellerLoader(
            { byId: () => ({ load: loadById }) } as any,
            new RequestContextCacheService(),
            { findOne } as any,
            { translate: (entity: Seller) => entity } as any,
        );
        return { loader, loadById, findOne };
    }

    const createContext = (apiType: 'admin' | 'shop') => ({ apiType }) as RequestContext;

    it.each([null, undefined])('returns undefined for the offer of the shop (%s)', async sellerId => {
        const { loader, loadById, findOne } = setUp();
        expect(await loader.load(createContext('shop'), sellerId)).toBeUndefined();
        expect(await loader.load(createContext('admin'), sellerId)).toBeUndefined();
        expect(loadById).not.toHaveBeenCalled();
        expect(findOne).not.toHaveBeenCalled();
    });

    it('loads the Seller in a batch in the Shop API', async () => {
        const { loader, loadById, findOne } = setUp();
        expect(await loader.load(createContext('shop'), 1)).toBe(seller);
        expect(loadById).toHaveBeenCalledWith(1);
        expect(findOne).not.toHaveBeenCalled();
    });

    it('returns undefined in the Admin API for a Seller the administrator may not see', async () => {
        const { loader, loadById, findOne } = setUp(false);
        const ctx = createContext('admin');
        expect(await loader.load(ctx, 1)).toBeUndefined();
        expect(findOne).toHaveBeenCalledWith(ctx, 1, { includeListedStores: true });
        expect(loadById).not.toHaveBeenCalled();
    });

    it('checks each Seller once in a request to the Admin API', async () => {
        const { loader, findOne } = setUp();
        const ctx = createContext('admin');
        await Promise.all([loader.load(ctx, 1), loader.load(ctx, 1)]);
        await loader.load(ctx, 1);
        expect(findOne).toHaveBeenCalledTimes(1);
    });
});
