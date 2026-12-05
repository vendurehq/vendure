import { describe } from 'vitest';

import { testConfig } from '../../../e2e-common/test-config';

import { multivendor } from './fixtures/v3-channels/multivendor';
import { storefrontRehearsalSuite } from './utils/storefront-rehearsal-suite';

describe('migration rehearsal: which storefront each token opens, with the multivendor fixture', () => {
    storefrontRehearsalSuite([multivendor], testConfig());
});
