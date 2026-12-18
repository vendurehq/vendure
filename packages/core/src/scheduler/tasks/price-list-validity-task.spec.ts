import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { defaultConfig } from '../../config/default-config';
import { PriceListValidityService } from '../../service/helpers/price-list/price-list-validity.service';

import { priceListValidityTask } from './price-list-validity-task';

describe('priceListValidityTask', () => {
    it('is a default task', () => {
        expect(defaultConfig.schedulerOptions.tasks).toContain(priceListValidityTask);
    });

    it('publishes the changes through the PriceListValidityService', async () => {
        const result = { started: 1, ended: 0 };
        const publishChanges = vi.fn().mockResolvedValue(result);
        const injector = { get: vi.fn().mockReturnValue({ publishChanges }) };
        const scheduledContext = RequestContext.empty();

        const returned = await priceListValidityTask.options.execute({
            injector: injector as any,
            scheduledContext,
            params: {},
        });

        expect(returned).toBe(result);
        expect(injector.get).toHaveBeenCalledWith(PriceListValidityService);
        expect(publishChanges).toHaveBeenCalledWith(scheduledContext);
    });
});
