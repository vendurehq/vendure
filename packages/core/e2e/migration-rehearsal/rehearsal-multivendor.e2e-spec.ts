import { describe } from 'vitest';

import { testConfig } from '../../../../e2e-common/test-config';
import { multivendor } from '../fixtures/v3-channels/multivendor';

import { rehearsalSuite } from './rehearsal-suite';

// bobs-parts is a pure Seller: its token opens the marketplace Store (acceptPureSellerTokens).
// alices-wares is a Seller and a Store, and keeps its storefront.
describe('migration rehearsal: the multivendor fixture behaves the same after migrateChannelsFromV3()', () => {
    rehearsalSuite([multivendor], testConfig());
});
