import { describe } from 'vitest';

import { testConfig } from '../../../e2e-common/test-config';

import { v3ChannelFixtures } from './fixtures/v3-channels';
import { storefrontRehearsalSuite } from './utils/storefront-rehearsal-suite';

// The multivendor fixture needs a plugin, so it runs in migration-rehearsal-storefront-multivendor.e2e-spec.ts
describe('migration rehearsal: which storefront each token opens', () => {
    storefrontRehearsalSuite(v3ChannelFixtures, testConfig());
});
