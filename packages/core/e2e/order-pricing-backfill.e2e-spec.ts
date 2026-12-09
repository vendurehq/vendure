import { testConfig } from '../../../e2e-common/test-config';

import { orderPricingBackfillTests } from './utils/order-pricing-backfill-tests';

// OSS-1833: the database side of the v4 order pricing backfill, with integer IDs.
orderPricingBackfillTests(testConfig(), { uuids: false });
