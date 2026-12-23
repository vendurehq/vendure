import { testConfig } from '@tools/e2e/test-config';
import { ChannelsMigrationReport } from '@vendure/core/upgrade';
import { Table } from 'typeorm';
import { describe, expect } from 'vitest';

import { v3ChannelFixtures } from './fixtures/v3-channels';
import { channelsMigrationSuite } from './utils/channels-migration-suite';

/** The detected patterns of the report, as `kind: channel codes -> what to merge into`. */
const patternsOf = (report: ChannelsMigrationReport) =>
    report.patterns.map(p => `${p.kind}: ${p.channelCodes.join(', ')} -> ${p.mergeInto ?? 'no merge'}`);
// The v3 join table of a PoolScoped plugin entity, which the tenants report reads
const POOL_THING_TABLE = 'test_pool_thing';
const POOL_THING_JOIN_TABLE = 'test_pool_thing_channels_channel';

const defaultChannelAdminsOf = (report: ChannelsMigrationReport) =>
    report.review.defaultChannelAdmins?.users.map(u => u.identifier).sort();

// The multivendor fixture needs a plugin, so it runs in migrate-channels-multivendor.e2e-spec.ts
describe('migrateChannelsFromV3()', () => {
    channelsMigrationSuite(
        v3ChannelFixtures,
        testConfig(),
        {
            regions: (result, queryRunner, loaded, report) => {
                expect(patternsOf(report)).toEqual(['regions: at, ch, de -> markets']);
                expect(defaultChannelAdminsOf(report)).toEqual(['head-office@example.com']);
                expect(report.review.sharedStockLocations.map(l => [l.name, l.ownerChannelCode])).toEqual([
                    ['EU Warehouse', '__default_channel__'],
                ]);
            },
            touchpoints: (result, queryRunner, loaded, report) => {
                expect(patternsOf(report)).toEqual(['touchpoints: app, web -> salesChannels']);
                expect(defaultChannelAdminsOf(report)).toEqual(['manager@example.com']);
            },
            b2b_segments: (result, queryRunner, loaded, report) => {
                expect(patternsOf(report)).toEqual([
                    'b2bSegments: education, wholesale -> priceLists',
                    'b2bSegmentsWithOtherProducts: trade -> no merge',
                ]);
                expect(defaultChannelAdminsOf(report)).toEqual(['sales@example.com']);
            },
            tenants: async (result, queryRunner, loaded, report) => {
                expect(patternsOf(report)).toEqual(['tenants: acme, globex -> no merge']);
                expect(defaultChannelAdminsOf(report)).toEqual(['platform@example.com']);
                // Row 1 is in both pools. Row 2 is in one, and the default Channel doesn't count for row 3
                expect(report.review.poolConflicts).toEqual([
                    { entity: 'TestPoolThing', id: '1', pools: ['acme', 'globex'] },
                ]);
                expect(report.review.entityRowsInNoChannel).toEqual([
                    { entity: 'TestPoolThing', shape: 'PoolScoped', rows: 2, sampleIds: ['4', '5'] },
                ]);
                await queryRunner.dropTable(POOL_THING_JOIN_TABLE, true);
                await queryRunner.dropTable(POOL_THING_TABLE, true);
            },
            // A single-channel installation lists every product without a row
            single_shop: async (result, queryRunner, loaded, report) => {
                expect(patternsOf(report)).toEqual([]);
                // An API key is listed by its name: the identifier of its User is generated
                expect(defaultChannelAdminsOf(report)).toEqual([
                    'API key "integration"',
                    'orders@example.com',
                ]);
                expect(result.steps.storeCatalog?.listings).toEqual({ listed: 0, paused: 0 });
                // The API key's grant on the default Channel is copied as global, then narrowed to
                // the default Store, where a v3 key worked. removeLegacyChannelTables() keeps it.
                const e = (name: string) => queryRunner.connection.driver.escape(name);
                const keyAssignments: Array<{ storeId: unknown; sellerId: unknown }> =
                    await queryRunner.query(
                        `SELECT ra.${e('storeId')} AS ${e('storeId')}, ra.${e('sellerId')} AS ${e('sellerId')}
                 FROM ${e('role_assignment')} ra
                 INNER JOIN ${e('api_key')} k ON k.${e('userId')} = ra.${e('userId')}`,
                    );
                const [defaultChannel]: Array<{ id: unknown }> = await queryRunner.query(
                    `SELECT ${e('id')} AS ${e('id')} FROM ${e('channel')} WHERE ${e('code')} = '__default_channel__'`,
                );
                expect(keyAssignments.map(a => [String(a.storeId), a.sellerId])).toEqual([
                    [String(defaultChannel.id), null],
                ]);
            },
        },
        {
            tenants: {
                reportEntities: {
                    TestPoolThing: { shape: 'PoolScoped', channelJoinTable: POOL_THING_JOIN_TABLE },
                },
                beforeMigrate: async queryRunner => {
                    await queryRunner.createTable(
                        new Table({
                            name: POOL_THING_TABLE,
                            columns: [{ name: 'id', type: 'int', isPrimary: true }],
                        }),
                        true,
                    );
                    await queryRunner.query(
                        `INSERT INTO ${queryRunner.connection.driver.escape(POOL_THING_TABLE)} VALUES (1), (2), (3), (4), (5)`,
                    );
                    await queryRunner.createTable(
                        new Table({
                            name: POOL_THING_JOIN_TABLE,
                            columns: [
                                { name: 'testPoolThingId', type: 'int', isPrimary: true },
                                { name: 'channelId', type: 'int', isPrimary: true },
                            ],
                            // The report finds the table of the entity by this foreign key
                            foreignKeys: [
                                {
                                    columnNames: ['testPoolThingId'],
                                    referencedTableName: POOL_THING_TABLE,
                                    referencedColumnNames: ['id'],
                                },
                            ],
                        }),
                        true,
                    );
                    const e = (name: string) => queryRunner.connection.driver.escape(name);
                    const idOf = async (code: string) =>
                        Number(
                            (
                                await queryRunner.query(
                                    `SELECT ${e('id')} AS ${e('id')} FROM ${e('channel')} WHERE ${e('code')} = '${code}'`,
                                )
                            )[0].id,
                        );
                    const [acme, globex, defaultId] = [
                        await idOf('acme'),
                        await idOf('globex'),
                        await idOf('__default_channel__'),
                    ];
                    for (const [rootId, channelId] of [
                        [1, acme],
                        [1, globex],
                        [2, acme],
                        [3, defaultId],
                        [3, globex],
                    ]) {
                        await queryRunner.query(
                            `INSERT INTO ${queryRunner.connection.driver.escape(POOL_THING_JOIN_TABLE)} VALUES (${Number(rootId)}, ${Number(channelId)})`,
                        );
                    }
                },
            },
        },
    );
});
