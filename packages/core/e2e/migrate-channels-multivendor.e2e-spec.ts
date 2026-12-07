import { describe, expect } from 'vitest';

import { testConfig } from '../../../e2e-common/test-config';

import { multivendor } from './fixtures/v3-channels/multivendor';
import { channelsMigrationSuite } from './utils/channels-migration-suite';

describe('migrateChannelsFromV3() with the multivendor fixture', () => {
    channelsMigrationSuite([multivendor], testConfig(), {
        // TODO(v4-channels P9-1): seller detection makes bobs-parts a Seller and alices-wares a "Seller + Store".
        multivendor: result => {
            expect(result.preview.channels.map(c => c.code)).toEqual(
                expect.arrayContaining(['alices-wares', 'bobs-parts']),
            );
            expect(result.after.stores).toBe(result.preview.before.channels);
            expect(result.steps.ordersToStores?.sellerOrders).toBeGreaterThan(0);
        },
    });
});
