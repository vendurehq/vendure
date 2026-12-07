import { describe, expect } from 'vitest';

import { testConfig } from '../../../e2e-common/test-config';

import { v3ChannelFixtures } from './fixtures/v3-channels';
import { channelsMigrationSuite } from './utils/channels-migration-suite';

// The multivendor fixture needs a plugin, so it runs in migrate-channels-multivendor.e2e-spec.ts
describe('migrateChannelsFromV3()', () => {
    channelsMigrationSuite(v3ChannelFixtures, testConfig(), {
        // A single-channel installation lists every product without a row
        single_shop: result => {
            expect(result.steps.storeCatalog?.listings).toEqual({ approved: 0, paused: 0 });
        },
    });
});
