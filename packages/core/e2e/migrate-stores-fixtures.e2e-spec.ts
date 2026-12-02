import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { LoadedFixture, loadFixture, v3ChannelFixtures } from './fixtures/v3-channels';
import { summarizeChannels } from './fixtures/v3-channels/summarize';

describe('v3 multi-channel fixtures', () => {
    const config = testConfig();

    describe.each(v3ChannelFixtures)('$name', fixture => {
        let loaded: LoadedFixture;

        beforeAll(async () => {
            loaded = await loadFixture(fixture, config, 'stores');
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await loaded?.server.destroy();
        });

        it('has the expected data in each channel', async () => {
            expect(await summarizeChannels(loaded.server)).toMatchSnapshot();
        });
    });
});
