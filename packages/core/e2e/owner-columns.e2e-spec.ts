import { mergeConfig } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { testConfig } from '../../../e2e-common/test-config';

import { TestOwnerColumnsPlugin } from './fixtures/test-plugins/owner-columns-test-plugin';
import { describeOwnerColumnsSuite } from './utils/owner-columns-suite';

const env = createTestEnvironment(
    mergeConfig(testConfig(), {
        plugins: [TestOwnerColumnsPlugin],
    }),
);

describeOwnerColumnsSuite({
    label: 'integer ids',
    env,
    init: () =>
        env.server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        }),
    uuid: false,
});
