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
            // Counted by hand from the fixture: the default Channel's order and its seller Orders
            // of bobs-parts and alices-wares, and alices-wares' own order and its seller Order
            expect(result.after.ordersByStore).toEqual({ __default_channel__: 3, 'alices-wares': 2 });
            expect(result.steps.ordersToStores?.sellerOrders).toBe(3);
        },
    });
});
