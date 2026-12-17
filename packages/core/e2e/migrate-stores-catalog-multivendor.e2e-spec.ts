import { testConfig } from '@tools/e2e/test-config';
import { describe } from 'vitest';

import { multivendor } from './fixtures/v3-channels/multivendor';
import { storeCatalogMigrationSuite } from './utils/store-catalog-migration-suite';

describe('migrateStoreCatalog() with the multivendor fixture', () => {
    storeCatalogMigrationSuite([multivendor], testConfig());
});
