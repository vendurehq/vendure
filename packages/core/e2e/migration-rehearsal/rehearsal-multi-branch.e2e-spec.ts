import { testConfig } from '@tools/e2e/test-config';
import { describe } from 'vitest';

import { multiBranch } from '../fixtures/v3-channels/multi-branch';

import { rehearsalSuite } from './rehearsal-suite';

describe('migration rehearsal: multi-branch quick-commerce behaves the same after migrateChannelsFromV3()', () => {
    rehearsalSuite([multiBranch], testConfig());
});
