import { mergeConfig, UuidIdStrategy } from '@vendure/core';

import { testConfig } from '../../../e2e-common/test-config';

import { orderPricingBackfillTests } from './utils/order-pricing-backfill-tests';

// OSS-1834: the tests of order-pricing-backfill.e2e-spec.ts with UUID IDs.
orderPricingBackfillTests(
    mergeConfig(testConfig(), { entityOptions: { entityIdStrategy: new UuidIdStrategy() } }),
    { uuids: true },
);
