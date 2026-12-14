import { testConfig } from '@tools/e2e/test-config';
import { describe } from 'vitest';

import { v3ChannelFixtures } from '../fixtures/v3-channels';

import { rehearsalSuite } from './rehearsal-suite';

// The multivendor fixture needs a plugin, so it runs in rehearsal-multivendor.e2e-spec.ts
describe('migration rehearsal: the v3 fixtures behave the same after migrateChannelsFromV3()', () => {
    rehearsalSuite(v3ChannelFixtures, testConfig());
});
