import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';

import { PriceListValidityService } from './price-list-validity.service';

describe('PriceListValidityService.publishChanges()', () => {
    it('does nothing when the clock is behind the last run', async () => {
        const connection = { getRepository: vi.fn() };
        const eventBus = { publish: vi.fn() };
        const settingsStore = {
            get: vi.fn().mockResolvedValue('2030-01-01T10:01:00.000Z'),
            set: vi.fn(),
        };
        const service = new PriceListValidityService(
            connection as any,
            eventBus as any,
            settingsStore as any,
        );

        const result = await service.publishChanges(
            RequestContext.empty(),
            new Date('2030-01-01T10:00:00.000Z'),
        );

        expect(result).toEqual({ started: 0, ended: 0 });
        expect(connection.getRepository).not.toHaveBeenCalled();
        expect(eventBus.publish).not.toHaveBeenCalled();
        expect(settingsStore.set).not.toHaveBeenCalled();
    });
});
