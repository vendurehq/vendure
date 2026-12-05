import { describe } from 'vitest';

import { testConfig } from '../../../e2e-common/test-config';

import { multivendor } from './fixtures/v3-channels/multivendor';
import { orderStoresMigrationSuite } from './utils/order-stores-migration-suite';

// It has Aggregate and seller Orders
describe('migrateOrdersToStores() with the multivendor fixture', () => {
    orderStoresMigrationSuite([multivendor], testConfig());
});
