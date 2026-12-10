import { describe } from 'vitest';

import { testConfig } from '../../../../e2e-common/test-config';
import { multiBranch } from '../fixtures/v3-channels/multi-branch';

import { rehearsalSuite } from './rehearsal-suite';

describe('migration rehearsal: multi-branch quick-commerce behaves the same after migrateChannelsFromV3()', () => {
    rehearsalSuite([multiBranch], testConfig());
});
