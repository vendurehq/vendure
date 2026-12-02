import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { LoadedFixture, loadFixture, summarizeChannels } from './fixtures/v3-channels';
import { multivendor } from './fixtures/v3-channels/multivendor';

describe('v3 multivendor fixture', () => {
    const config = testConfig();

    describe.each([multivendor])('$name', fixture => {
        let loaded: LoadedFixture;

        beforeAll(async () => {
            loaded = await loadFixture(fixture, config);
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await loaded?.server.destroy();
        });

        it('has the expected data in each channel', async () => {
            expect(await summarizeChannels(loaded.server)).toMatchSnapshot();
        });
    });
});
