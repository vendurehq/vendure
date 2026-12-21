import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { ListingStatus } from '../../entity/listing/listing.entity';
import { Store } from '../../entity/store/store.entity';
import { StoreEvent } from '../../event-bus/events/store-event';

import { StoreService } from './store.service';

describe('StoreService', () => {
    function createStoreService(options: { store?: Store } = {}) {
        const store = options.store ?? new Store({ id: 2, code: 'store-b', customFields: {} });
        const save = vi.fn(async () => store);
        const findOne = vi.fn(async () => store);
        const exists = vi.fn(async () => true);
        const connection = {
            getRepository: vi.fn(() => ({ save, findOne, exists })),
        };
        const roleService = {
            getActiveUserVisibleScopes: vi.fn(async () => undefined),
        };
        const customFieldRelationService = {
            updateRelations: vi.fn(async () => store),
        };
        const eventBus = {
            publish: vi.fn(async () => undefined),
            ofType: vi.fn(() => ({ subscribe: vi.fn() })),
        };
        const service = new StoreService(
            connection as any,
            {} as any,
            {} as any,
            customFieldRelationService as any,
            eventBus as any,
            {} as any,
            {} as any,
            roleService as any,
        );
        return { service, customFieldRelationService, eventBus, save, exists, store };
    }

    it('saves the Store, writes its custom field relations and publishes a StoreEvent on update', async () => {
        const { service, customFieldRelationService, eventBus, save } = createStoreService();
        const ctx = RequestContext.empty();

        await service.update(ctx, {
            id: 2,
            customFields: { publicTag: 'updated' },
        });

        expect(save).toHaveBeenCalledTimes(1);
        expect(customFieldRelationService.updateRelations).toHaveBeenCalledTimes(1);
        expect(save.mock.invocationCallOrder[0]).toBeLessThan(
            customFieldRelationService.updateRelations.mock.invocationCallOrder[0],
        );
        expect(eventBus.publish).toHaveBeenCalledWith(expect.any(StoreEvent));
    });

    it('drops the cached Store scopes of the update', async () => {
        const { service } = createStoreService();
        const clearCache = vi.spyOn(service as any, 'clearCache');
        const ctx = RequestContext.empty();

        await service.update(ctx, { id: 2, outOfStockThreshold: 5 });

        expect(clearCache).toHaveBeenCalledWith(ctx);
    });

    // The access check of a Seller's request and the reads of the request (ListingService
    // getStoreIdsOfSeller(), cached per request) must give one answer, so the check is not cached
    // across requests: a Listing paused on another instance takes effect on the next request.
    it('reads whether a Seller sells in a Store on every call', async () => {
        const { service, exists } = createStoreService();
        exists.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

        expect(await service.sellerSellsInStore(undefined, 7, 2)).toBe(true);
        expect(await service.sellerSellsInStore(undefined, 7, 2)).toBe(false);
        expect(exists).toHaveBeenCalledTimes(2);
        expect(exists).toHaveBeenCalledWith({
            where: { sellerId: 7, storeId: 2, status: ListingStatus.APPROVED },
        });
    });
});
