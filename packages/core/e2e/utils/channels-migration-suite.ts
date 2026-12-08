import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import {
    buildChannelsMigrationReport,
    ChannelService,
    ChannelsMigrationOptions,
    ChannelsMigrationReport,
    ChannelsMigrationResult,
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
import {
    DEFAULT,
    FixtureDefinition,
    fixturePools,
    LoadedFixture,
    loadFixture,
    summarizeChannels,
} from '../fixtures/v3-channels';

import { countMigratedRows, rewindChannelsToV3, runGeneratedV4Statements } from './channels-v3';

const silent = { info: () => undefined, warn: () => undefined };

/**
 * The Orders of each Store, by Channel code, from the orders the fixture places: one per order,
 * in its Channel. `undefined` for a fixture whose orders are split into seller Orders, which its
 * spec checks with hand-written counts.
 */
function expectedOrdersByStore(fixture: FixtureDefinition): Record<string, number> | undefined {
    if (fixture.orders?.some(order => order.sellers)) {
        return undefined;
    }
    const counts: Record<string, number> = {};
    for (const order of fixture.orders ?? []) {
        const code = order.channel === DEFAULT ? DEFAULT_CHANNEL_CODE : order.channel;
        counts[code] = (counts[code] ?? 0) + 1;
    }
    return counts;
}

/**
 * For each fixture: rewinds its data to v3, previews the migration, migrates it with
 * `prepareChannelsMigration()`, `migrateChannelsFromV3()` and `removeLegacyChannelTables()`, and
 * checks the counts against the preview, and the data of each Channel against a snapshot.
 */
export function channelsMigrationSuite(
    fixtures: FixtureDefinition[],
    config: Required<VendureConfig>,
    expectations: {
        [fixture: string]: (
            result: ChannelsMigrationResult,
            queryRunner: QueryRunner,
            loaded: LoadedFixture,
            report: ChannelsMigrationReport,
        ) => void | Promise<void>;
    } = {},
    options: {
        [fixture: string]: {
            /** Passed to the preview and to each run of the migration. */
            sellerChannels?: ChannelsMigrationOptions['sellerChannels'];
            /** Passed to the report only, as `entities`. */
            reportEntities?: ChannelsMigrationOptions['entities'];
            /** Changes the rewound v3 data before the preview. */
            beforeMigrate?: (queryRunner: QueryRunner, loaded: LoadedFixture) => Promise<void>;
        };
    } = {},
) {
    describe.each(fixtures)('$name', fixture => {
        let loaded: LoadedFixture;
        let queryRunner: QueryRunner;
        let result: ChannelsMigrationResult;
        let report: ChannelsMigrationReport;
        // Set once the migration finished, so that the tests which read its result don't run
        // next to a migration which timed out and is still running
        let migrated = false;

        beforeAll(async () => {
            loaded = await loadFixture({ ...fixture, name: `${fixture.name}_channels` }, config);
            queryRunner = loaded.server.app.get(TransactionalConnection).rawConnection.createQueryRunner();
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            await queryRunner?.release();
            await loaded?.server.destroy();
        });

        it(
            'migrates the v3 data as the preview predicts',
            async () => {
                await rewindChannelsToV3(queryRunner);
                await options[fixture.name]?.beforeMigrate?.(queryRunner, loaded);
                const sellerChannels = options[fixture.name]?.sellerChannels;
                // The rewind deletes the Stores, so the pools come from the fixture, as from a project's options
                const poolForChannel = fixturePools(fixture);
                const preview = await previewChannelsMigration(queryRunner, {
                    poolForChannel,
                    sellerChannels,
                });
                // The report reads the same v3 data, and writes nothing either
                report = await buildChannelsMigrationReport(queryRunner, {
                    poolForChannel,
                    sellerChannels,
                    entities: options[fixture.name]?.reportEntities,
                });

                await prepareChannelsMigration(queryRunner);
                await runGeneratedV4Statements(queryRunner);
                result = await migrateChannelsFromV3(queryRunner, {
                    log: silent,
                    poolForChannel,
                    sellerChannels,
                });
                const removal = await removeLegacyChannelTables(queryRunner, { log: silent });
                migrated = true;
                // Every v3 assignment and price was applied, so nothing is reported before the drop
                expect(removal.catalogAssignments.notApplied).toEqual([]);
                expect(removal.prices.notApplied).toEqual([]);
                // The server caches the Store mirror of each token
                loaded.server.app.get(ChannelService).clearStoreCaches();

                expect(result.after).toEqual(preview.after);
                // The prediction shares its choice of each Order's Store with the migration, so the
                // Orders per Store are also checked against the fixture's own orders
                const fixtureOrders = expectedOrdersByStore(fixture);
                if (fixtureOrders) {
                    expect(result.after.ordersByStore).toEqual(fixtureOrders);
                }
                expect(result.preview.after).toEqual(preview.after);
                expect(result.stepsRun).toEqual(Object.keys(result.steps));
                expect(result.stepsSkipped).toEqual([]);
                expect({ preview, stepsRun: result.stepsRun }).toMatchSnapshot();
                expect(report).toMatchSnapshot();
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
                await expectations[fixture.name]?.(result, queryRunner, loaded, report);
                // A migration through all its steps takes longer than a test on a loaded MySQL or MariaDB
            },
            TEST_SETUP_TIMEOUT_MS,
        );

        it('has the expected data in each Store', async ({ skip }) => {
            skip(!migrated, 'the migration did not finish');
            expect(await summarizeChannels(loaded.server)).toMatchSnapshot();
        });

        it(
            'writes nothing when it runs again',
            async ({ skip }) => {
                skip(!migrated, 'the migration did not finish');
                const before = await countMigratedRows(queryRunner);
                const summary = await summarizeChannels(loaded.server);
                const again = await migrateChannelsFromV3(queryRunner, {
                    log: silent,
                    poolForChannel: fixturePools(fixture),
                    sellerChannels: options[fixture.name]?.sellerChannels,
                });
                await removeLegacyChannelTables(queryRunner, { log: silent });

                // Their v3 tables are gone
                expect(again.stepsSkipped).toEqual(['customerPools', 'customerStoreLinks', 'apiKeys']);
                expect(await countMigratedRows(queryRunner)).toEqual(before);
                expect(await summarizeChannels(loaded.server)).toEqual(summary);
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });
}
