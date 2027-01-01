import { CacheService, DefaultCachePlugin, mergeConfig } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

describe('DefaultCachePlugin (sql) invalidating more items than one delete batch', () => {
    let cacheService: CacheService;
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultCachePlugin.init({ cacheSize: 10_000 })],
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        cacheService = server.app.get(CacheService);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('invalidates every item of a tag that has more than 1000 items', async () => {
        const itemCount = 2500;
        for (let i = 0; i < itemCount; i++) {
            await cacheService.set(`bulkKey${i}`, `value${i}`, { tags: ['bulkTag'] });
        }

        await cacheService.invalidateTags(['bulkTag']);

        const remaining: string[] = [];
        for (let i = 0; i < itemCount; i++) {
            if ((await cacheService.get(`bulkKey${i}`)) !== undefined) {
                remaining.push(`bulkKey${i}`);
            }
        }
        expect(remaining.length).toBe(0);
    }, 120_000);
});
