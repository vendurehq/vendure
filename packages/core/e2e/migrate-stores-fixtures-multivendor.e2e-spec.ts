import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { LoadedFixture, loadFixture, multivendor } from './fixtures/v3-channels';
import { summarizeChannels } from './fixtures/v3-channels/summarize';

describe('v3 multivendor fixture', () => {
    const config = testConfig();

    describe.each([multivendor])('$name', fixture => {
        let loaded: LoadedFixture;

        beforeAll(async () => {
            loaded = await loadFixture(fixture, config, 'mv');
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await loaded?.server.destroy();
        });

        it('has the expected data in each channel', async () => {
            expect(await summarizeChannels(loaded.server)).toMatchSnapshot();
        });
    });
});
