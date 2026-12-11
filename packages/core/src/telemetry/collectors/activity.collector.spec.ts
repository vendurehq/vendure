import { afterEach, describe, expect, it } from 'vitest';

import { ActivityCollector, recordTelemetryJobEnqueued } from './activity.collector';

describe('ActivityCollector', () => {
    let collector: ActivityCollector;

    afterEach(() => {
        collector?.onApplicationShutdown();
    });

    it('buckets shop/admin/job counts and resets on collectAndReset()', () => {
        collector = new ActivityCollector();

        collector.recordShopApiRequest();
        collector.recordShopApiRequest();
        for (let i = 0; i < 150; i++) {
            collector.recordAdminApiRequest();
        }
        recordTelemetryJobEnqueued();

        const first = collector.collectAndReset();
        expect(first).toEqual({
            shopApiRequests: '1-100',
            adminApiRequests: '101-1k',
            jobsEnqueued: '1-100',
        });

        // Counters should reset to 0 after collection
        const second = collector.collectAndReset();
        expect(second).toEqual({
            shopApiRequests: '0',
            adminApiRequests: '0',
            jobsEnqueued: '0',
        });
    });

    it('detaches the job hook on shutdown', () => {
        collector = new ActivityCollector();
        collector.onApplicationShutdown();

        recordTelemetryJobEnqueued();

        expect(collector.collectAndReset().jobsEnqueued).toBe('0');
    });
});
