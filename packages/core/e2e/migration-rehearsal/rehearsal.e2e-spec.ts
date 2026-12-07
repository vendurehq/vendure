import { describe } from 'vitest';

import { testConfig } from '../../../../e2e-common/test-config';
import { v3ChannelFixtures } from '../fixtures/v3-channels';

import { rehearsalSuite } from './rehearsal-suite';

// The multivendor fixture needs a plugin, so it runs in rehearsal-multivendor.e2e-spec.ts
describe('migration rehearsal: the v3 fixtures behave the same after migrateChannelsFromV3()', () => {
    rehearsalSuite(v3ChannelFixtures, testConfig());
});
