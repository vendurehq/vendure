import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { storeMirrorTests } from './utils/store-mirror-tests';

/**
 * Each Channel is mirrored into a Store, a Market and a SalesChannel with the Channel's primary
 * key. See store-mirror-uuid.e2e-spec.ts for the same tests with UUID ids.
 */
describe('Store, Market and SalesChannel mirror of each Channel', () => {
    const env = createTestEnvironment(testConfig());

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
