import { mergeConfig, UuidIdStrategy } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe } from 'vitest';

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';

import { storeMirrorTests } from './utils/store-mirror-tests';

/**
 * The tests of store-mirror.e2e-spec.ts with UUID ids: the mirror rows take the Channel's UUID.
 */
describe('Store, Market and SalesChannel mirror with UuidIdStrategy', () => {
    const env = createTestEnvironment(
        mergeConfig(testConfig(), {
            entityOptions: { entityIdStrategy: new UuidIdStrategy() },
        }),
    );

    beforeAll(async () => {
        await env.server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await env.adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await env.server.destroy();
    });

    storeMirrorTests(env);
});
