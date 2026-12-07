import {
    ChannelsMigrationResult,
    ChannelService,
    migrateChannelsFromV3,
    prepareChannelsMigration,
    previewChannelsMigration,
    removeLegacyChannelTables,
    TransactionalConnection,
    VendureConfig,
} from '@vendure/core';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_SETUP_TIMEOUT_MS } from '../../../../e2e-common/test-config';
import { FixtureDefinition, LoadedFixture, loadFixture, summarizeChannels } from '../fixtures/v3-channels';

import { countMigratedRows, rewindChannelsToV3, runGeneratedV4Statements } from './channels-v3';

const silent = { info: () => undefined, warn: () => undefined };

/**
 * For each fixture: rewinds its data to v3, previews the migration, migrates it with
 * `prepareChannelsMigration()`, `migrateChannelsFromV3()` and `removeLegacyChannelTables()`, and
 * checks the counts against the preview, and the data of each Channel against a snapshot.
 */
export function channelsMigrationSuite(
    fixtures: FixtureDefinition[],
    config: Required<VendureConfig>,
    expectations: { [fixture: string]: (result: ChannelsMigrationResult) => void } = {},
) {
    describe.each(fixtures)('$name', fixture => {
        let loaded: LoadedFixture;
        let queryRunner: QueryRunner;
        let result: ChannelsMigrationResult;

        beforeAll(async () => {
            loaded = await loadFixture({ ...fixture, name: `${fixture.name}_channels` }, config);
            queryRunner = loaded.server.app.get(TransactionalConnection).rawConnection.createQueryRunner();
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await queryRunner?.release();
            await loaded?.server.destroy();
        });

        it('migrates the v3 data as the preview predicts', async () => {
            await rewindChannelsToV3(queryRunner);
            const preview = await previewChannelsMigration(queryRunner);

            await prepareChannelsMigration(queryRunner);
            await runGeneratedV4Statements(queryRunner);
            result = await migrateChannelsFromV3(queryRunner, { log: silent });
            await removeLegacyChannelTables(queryRunner, { log: silent });
            // The server caches the Store mirror of each token
            loaded.server.app.get(ChannelService).clearStoreCaches();

            expect(result.after).toEqual(preview.after);
            expect(result.preview.after).toEqual(preview.after);
            expect(result.stepsRun).toEqual(Object.keys(result.steps));
            expect(result.stepsSkipped).toEqual([]);
            expect({ preview, stepsRun: result.stepsRun }).toMatchSnapshot();
            for (const table of [
                'user_roles_role',
                'role_channels_channel',
                'api_key_channels_channel',
                'customer_channels_channel',
                'product_channels_channel',
                'collection_channels_channel',
                'product_variant_channels_channel',
                'product_variant_price',
            ]) {
                expect(await queryRunner.hasTable(table), table).toBe(false);
            }
            expectations[fixture.name]?.(result);
        });

        it('has the expected data in each Store', async () => {
            expect(await summarizeChannels(loaded.server)).toMatchSnapshot();
        });

        it('writes nothing when it runs again', async () => {
            const before = await countMigratedRows(queryRunner);
            const summary = await summarizeChannels(loaded.server);
            const again = await migrateChannelsFromV3(queryRunner, { log: silent });
            await removeLegacyChannelTables(queryRunner, { log: silent });

            // Their v3 tables are gone
            expect(again.stepsSkipped).toEqual(['customerPools', 'customerStoreLinks', 'apiKeys']);
            expect(await countMigratedRows(queryRunner)).toEqual(before);
            expect(await summarizeChannels(loaded.server)).toEqual(summary);
        });
    });
}
