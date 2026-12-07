import { describe } from 'vitest';

import { testConfig } from '../../../../e2e-common/test-config';
import { multivendor } from '../fixtures/v3-channels/multivendor';

import { acceptSellerProductsWithoutPrice, rehearsalSuite } from './rehearsal-suite';

describe('migration rehearsal: the multivendor fixture behaves the same after migrateChannelsFromV3()', () => {
    rehearsalSuite([multivendor], testConfig(), {
        accepted: async queryRunner => [await acceptSellerProductsWithoutPrice(queryRunner)],
    });
});
