import { TEST_SETUP_TIMEOUT_MS } from '@tools/e2e/test-config';
import { StoreService, TransactionalConnection, VendureConfig } from '@vendure/core';
import { V3_DEFAULT_CHANNEL_CODE } from '@vendure/core/dist/migration-utils/v3-channels';
import { assertOrderStoresMigrated } from '@vendure/core/dist/migration-utils/v4_0_order_stores';
import {
    buildChannelsMigrationReport,
    ChannelsMigrationOptions,
    ChannelsMigrationReport,
    ChannelsMigrationResult,
    migrateChannelsFromV3,
    prepareChannelsMigration,
    previewChannelsMigration,
    removeLegacyChannelTables,
} from '@vendure/core/upgrade';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MigrationSql, withSqliteForeignKeysOff } from '../../src/migration-utils/migration-sql';
import { findTableReferences } from '../../src/migration-utils/table-references';
import { dropLegacyChannelTables } from '../../src/migration-utils/v4_0_legacy_channel_tables';
import {
    DEFAULT,
    FixtureDefinition,
    fixturePools,
    LoadedFixture,
    loadFixture,
    summarizeChannels,
} from '../fixtures/v3-channels';

import { countMigratedRows, rewindChannelsToV3, runGeneratedV4Statements } from './channels-v3';
import {
    clearOrderScopes,
    makeOrderStoreNullable,
    readOrderScopes,
    storeIdDeclaredNullableForGeneration,
    storeIdIsNullable,
} from './order-stores-migration-suite';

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
        const code = order.channel === DEFAULT ? V3_DEFAULT_CHANNEL_CODE : order.channel;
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
                // v3 servers still run, and create Orders without a Store
                expect(await storeIdIsNullable(queryRunner)).toBe(true);
                const [v3Order] = await readOrderScopes(queryRunner);
                await clearOrderScopes(
                    queryRunner,
                    `WHERE ${queryRunner.connection.driver.escape('id')} = ${v3Order.id}`,
                );
                // A Channel which a v3 server created since has no Store: removeLegacyChannelTables()
                // refuses before it drops anything, as MySQL and MariaDB would keep each drop
                const esc = (name: string) => queryRunner.connection.driver.escape(name);
                const channelColumns = (await new MigrationSql(queryRunner).columns('channel')).filter(
                    column => column !== 'id',
                );
                const copied = channelColumns.map(column =>
                    column === 'code' ? "'v3-late'" : column === 'token' ? "'v3-late-token'" : esc(column),
                );
                await queryRunner.query(
                    `INSERT INTO ${esc('channel')} (${channelColumns.map(esc).join(', ')})
                     SELECT ${copied.join(', ')} FROM ${esc('channel')} WHERE ${esc('code')} = '${V3_DEFAULT_CHANNEL_CODE}'`,
                );
                await expect(removeLegacyChannelTables(queryRunner, { log: silent })).rejects.toThrow(
                    'the Channel(s) "v3-late" have no Store',
                );
                expect(await queryRunner.hasTable('user_roles_role')).toBe(true);
                expect(await queryRunner.hasTable('product_channels_channel')).toBe(true);
                await queryRunner.query(`DELETE FROM ${esc('channel')} WHERE ${esc('code')} = 'v3-late'`);
                // The same for an Order which migrateOrdersToStores() cannot give a Store: a seller
                // Order whose aggregate Order, here itself, has none
                const order = esc('order');
                const byId = `WHERE ${esc('id')} = ${v3Order.id}`;
                const [{ type, aggregateOrderId }]: Array<{
                    type: string;
                    aggregateOrderId: string | number | null;
                }> = await queryRunner.query(
                    `SELECT ${esc('type')} AS ${esc('type')}, ${esc('aggregateOrderId')} AS ${esc('aggregateOrderId')}
                         FROM ${order} ${byId}`,
                );
                await queryRunner.query(
                    `UPDATE ${order} SET ${esc('type')} = 'Seller', ${esc('aggregateOrderId')} = ${v3Order.id} ${byId}`,
                );
                // A database migrated before the Seller detection recorded its result has no
                // v4_seller_channel table. The Channel check then passes only when every Channel has a
                // Store, and names each one which has none.
                const storeColumns = await new MigrationSql(queryRunner).columns('store');
                const [{ defaultStoreId }]: Array<{ defaultStoreId: string | number }> =
                    await queryRunner.query(
                        `SELECT MIN(${esc('id')}) AS ${esc('defaultStoreId')} FROM ${esc('store')}`,
                    );
                // The Seller Channels of the fixture which have no Store
                const storelessChannelIds = (
                    (await queryRunner.query(
                        `SELECT c.${esc('id')} AS ${esc('id')} FROM ${esc('channel')} c
                         WHERE NOT EXISTS (SELECT 1 FROM ${esc('store')} s WHERE s.${esc('id')} = c.${esc('id')})`,
                    )) as Array<{ id: string | number }>
                ).map(row => String(row.id));
                await queryRunner.renameTable('v4_seller_channel', 'v4_seller_channel_aside');
                try {
                    // Every Channel has a Store: the check reaches the Order
                    for (const channelId of storelessChannelIds) {
                        const values = storeColumns.map(column =>
                            column === 'id'
                                ? channelId
                                : column === 'code'
                                  ? `'without-seller-record-${channelId}'`
                                  : esc(column),
                        );
                        await queryRunner.query(
                            `INSERT INTO ${esc('store')} (${storeColumns.map(esc).join(', ')})
                             SELECT ${values.join(', ')} FROM ${esc('store')} WHERE ${esc('id')} = ${defaultStoreId}`,
                        );
                    }
                    await expect(removeLegacyChannelTables(queryRunner, { log: silent })).rejects.toThrow(
                        '1 Order(s) have no Store',
                    );
                    // A Channel without a Store, which the Seller detection did not see, is the only one named
                    await queryRunner.query(
                        `INSERT INTO ${esc('channel')} (${channelColumns.map(esc).join(', ')})
                         SELECT ${copied.join(', ')} FROM ${esc('channel')} WHERE ${esc('code')} = '${V3_DEFAULT_CHANNEL_CODE}'`,
                    );
                    await expect(removeLegacyChannelTables(queryRunner, { log: silent })).rejects.toThrow(
                        'the Channel(s) "v3-late" have no Store, and the Seller detection has not recorded',
                    );
                    await queryRunner.query(`DELETE FROM ${esc('channel')} WHERE ${esc('code')} = 'v3-late'`);
                } finally {
                    if (storelessChannelIds.length) {
                        await queryRunner.query(
                            `DELETE FROM ${esc('store')} WHERE ${esc('id')} IN (${storelessChannelIds.join(', ')})`,
                        );
                    }
                    await queryRunner.renameTable('v4_seller_channel_aside', 'v4_seller_channel');
                }
                await expect(removeLegacyChannelTables(queryRunner, { log: silent })).rejects.toThrow(
                    '1 Order(s) have no Store',
                );
                expect(await queryRunner.hasTable('user_roles_role')).toBe(true);
                expect(await queryRunner.hasTable('product_channels_channel')).toBe(true);
                await queryRunner.query(
                    `UPDATE ${order} SET ${esc('type')} = '${type}',
                     ${esc('aggregateOrderId')} = ${aggregateOrderId == null ? 'NULL' : String(aggregateOrderId)} ${byId}`,
                );
                const removal = await removeLegacyChannelTables(queryRunner, { log: silent });
                migrated = true;
                // It gives that Order its Store before it drops the v3 tables, then requires one
                expect(removal.orders.migrated).toBe(1);
                expect((await readOrderScopes(queryRunner)).find(o => o.id === v3Order.id)).toEqual(v3Order);
                expect(await storeIdIsNullable(queryRunner)).toBe(false);
                // Every v3 assignment and price was applied, so nothing is reported before the drop
                expect(removal.catalogAssignments.notApplied).toEqual([]);
                expect(removal.prices.notApplied).toEqual([]);
                // The Channel entity and the join tables of its assignment entities still map them,
                // so they are kept. Once they are gone, the same call drops them: see the last test.
                expect(removal.channelTables.dropped).not.toContain('channel');
                expect(removal.channelTables.kept).toContainEqual({ table: 'channel', reason: 'mapped' });
                expect(removal.channelTables.kept.every(k => k.reason === 'mapped')).toBe(true);
                // The server caches the Store mirror of each token
                loaded.server.app.get(StoreService).clearStoreCaches();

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
                    'facet_channels_channel',
                    'facet_value_channels_channel',
                    'asset_channels_channel',
                    'product_option_group_channels_channel',
                    'product_option_channels_channel',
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

        // Last, as the server can't run without its Channel tables
        it(
            'drops the v3 Channel tables once no entity maps them',
            async ({ skip }) => {
                skip(!migrated, 'the migration did not finish');
                // Without the Channel entity, the generated statements drop the columns which
                // refer to the channel table, such as session.activeChannelId
                const referencing = [
                    ...new Set(
                        (
                            await findTableReferences(new MigrationSql(queryRunner), ['channel'], {
                                foreignKeysOnly: true,
                            })
                        ).map(reference => reference.table),
                    ),
                ];
                const tables = await queryRunner.getTables(referencing);
                for (const table of tables) {
                    const toChannel = table.foreignKeys.filter(
                        fk => fk.referencedTableName.split('.').pop() === 'channel',
                    );
                    if (toChannel.length && !table.name.endsWith('_channels_channel')) {
                        await withSqliteForeignKeysOff(queryRunner, () =>
                            queryRunner.dropForeignKeys(table, toChannel),
                        );
                    }
                }
                const joinTables = referencing
                    .map(name => name.split('.').pop() ?? '')
                    .filter(name => name.endsWith('_channels_channel'));
                expect(joinTables.length).toBeGreaterThan(0);

                const dropped = await dropLegacyChannelTables(queryRunner, {
                    log: silent,
                    isMapped: () => false,
                });

                expect(dropped.kept).toEqual([]);
                expect([...dropped.dropped].sort()).toEqual(
                    [...joinTables, 'v4_seller_channel', 'channel'].sort(),
                );
                for (const table of dropped.dropped) {
                    expect(await queryRunner.hasTable(table), table).toBe(false);
                }
                // Without the v3 tables, a v4 server refuses to start while order.storeId is nullable
                await makeOrderStoreNullable(queryRunner);
                await expect(assertOrderStoresMigrated(queryRunner, silent)).rejects.toThrow(
                    'but the v3 tables from which migrateOrdersToStores() reads their Store are gone',
                );
                // and a migration generated now makes the column NOT NULL
                expect(await storeIdDeclaredNullableForGeneration(queryRunner)).toBe(false);
                // Nothing is left to drop on another run
                expect(
                    await dropLegacyChannelTables(queryRunner, { log: silent, isMapped: () => false }),
                ).toEqual({ dropped: [], kept: [] });
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });
}
