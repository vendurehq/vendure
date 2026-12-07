import { ChannelsMigrationReport } from '@vendure/core';
import { describe, expect } from 'vitest';

import { testConfig } from '../../../e2e-common/test-config';

import { v3ChannelFixtures } from './fixtures/v3-channels';
import { channelsMigrationSuite } from './utils/channels-migration-suite';

/** The detected patterns of the report, as `kind: channel codes -> what to merge into`. */
const patternsOf = (report: ChannelsMigrationReport) =>
    report.patterns.map(p => `${p.kind}: ${p.channelCodes.join(', ')} -> ${p.mergeInto ?? 'no merge'}`);
const defaultChannelAdminsOf = (report: ChannelsMigrationReport) =>
    report.review.defaultChannelAdmins?.users.map(u => u.identifier).sort();

// The multivendor fixture needs a plugin, so it runs in migrate-channels-multivendor.e2e-spec.ts
describe('migrateChannelsFromV3()', () => {
    channelsMigrationSuite(v3ChannelFixtures, testConfig(), {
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
        tenants: (result, queryRunner, loaded, report) => {
            expect(patternsOf(report)).toEqual(['tenants: acme, globex -> no merge']);
            expect(defaultChannelAdminsOf(report)).toEqual(['platform@example.com']);
        },
        // A single-channel installation lists every product without a row
        single_shop: async (result, queryRunner, loaded, report) => {
            expect(patternsOf(report)).toEqual([]);
            // An API key is listed by its name: the identifier of its User is generated
            expect(defaultChannelAdminsOf(report)).toEqual(['API key "integration"', 'orders@example.com']);
            expect(result.steps.storeCatalog?.listings).toEqual({ approved: 0, paused: 0 });
            // The API key's grant on the default Channel is copied as global, then narrowed to
            // the default Store, where a v3 key worked. removeLegacyChannelTables() keeps it.
            const e = (name: string) => queryRunner.connection.driver.escape(name);
            const keyAssignments: Array<{ storeId: unknown; sellerId: unknown }> = await queryRunner.query(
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
    });
});
