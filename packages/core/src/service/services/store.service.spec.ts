import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { Channel } from '../../entity/channel/channel.entity';
import { Store } from '../../entity/store/store.entity';
import { StoreEvent } from '../../event-bus/events/store-event';

import { StoreService } from './store.service';

describe('StoreService', () => {
    function createStoreService(options: { store?: Store } = {}) {
        const store = options.store ?? new Store({ id: 2, code: 'store-b', customFields: {} });
        const save = vi.fn(async () => store);
        const findOne = vi.fn(async () => store);
        const getEntityOrThrow = vi.fn(async () => store);
        const connection = {
            getEntityOrThrow,
            getRepository: vi.fn(() => ({ save, findOne })),
        };
        const channelService = {
            create: vi.fn(async () => new Channel({ id: store.id, code: store.code })),
            update: vi.fn(async () => new Channel({ id: store.id, code: store.code })),
            clearStoreCaches: vi.fn(),
        };
        const roleService = {
            getActiveUserVisibleScopes: vi.fn(async () => undefined),
        };
        const customFieldRelationService = {
            updateRelations: vi.fn(async () => store),
        };
        const eventBus = {
            publish: vi.fn(async () => undefined),
        };
        const service = new StoreService(
            connection as any,
            {} as any,
            channelService as any,
            roleService as any,
            customFieldRelationService as any,
            eventBus as any,
        );
        return { service, channelService, customFieldRelationService, eventBus, save };
    }

    it('clears store caches in writeCustomFields after updating Store customFields', async () => {
        const { service, channelService, customFieldRelationService, eventBus, save } = createStoreService();
        const ctx = RequestContext.empty();

        await service.update(ctx, {
            id: 2,
            customFields: { publicTag: 'updated' },
        });

        expect(save).toHaveBeenCalledTimes(1);
        expect(customFieldRelationService.updateRelations).toHaveBeenCalledTimes(1);
        expect(channelService.clearStoreCaches).toHaveBeenCalledWith(ctx);
        expect(channelService.clearStoreCaches.mock.invocationCallOrder[0]).toBeGreaterThan(
            customFieldRelationService.updateRelations.mock.invocationCallOrder[0],
        );
        expect(eventBus.publish).toHaveBeenCalledWith(expect.any(StoreEvent));
    });

    it('does not call clearStoreCaches from writeCustomFields when customFields is omitted', async () => {
        const { service, channelService } = createStoreService();
        const ctx = RequestContext.empty();

        await service.update(ctx, { id: 2, outOfStockThreshold: 5 });

        expect(channelService.clearStoreCaches).not.toHaveBeenCalled();
    });
});
