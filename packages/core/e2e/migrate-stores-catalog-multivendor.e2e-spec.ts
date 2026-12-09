import { describe } from 'vitest';

import { testConfig } from '../../../e2e-common/test-config';

import { multivendor } from './fixtures/v3-channels/multivendor';
import { storeCatalogMigrationSuite } from './utils/store-catalog-migration-suite';

describe('migrateStoreCatalog() with the multivendor fixture', () => {
    storeCatalogMigrationSuite([multivendor], testConfig());
});
