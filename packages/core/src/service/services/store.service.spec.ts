import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { Store } from '../../entity/store/store.entity';
import { StoreEvent } from '../../event-bus/events/store-event';

import { StoreService } from './store.service';

describe('StoreService', () => {
    function createStoreService(options: { store?: Store } = {}) {
        const store = options.store ?? new Store({ id: 2, code: 'store-b', customFields: {} });
        const save = vi.fn(async () => store);
        const findOne = vi.fn(async () => store);
        const connection = {
            getRepository: vi.fn(() => ({ save, findOne })),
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
        return { service, customFieldRelationService, eventBus, save, store };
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
});
