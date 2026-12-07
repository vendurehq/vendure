import { describe, expect } from 'vitest';

import { testConfig } from '../../../e2e-common/test-config';

import { v3ChannelFixtures } from './fixtures/v3-channels';
import { channelsMigrationSuite } from './utils/channels-migration-suite';

// The multivendor fixture needs a plugin, so it runs in migrate-channels-multivendor.e2e-spec.ts
describe('migrateChannelsFromV3()', () => {
    channelsMigrationSuite(v3ChannelFixtures, testConfig(), {
        // A single-channel installation lists every product without a row
        single_shop: async (result, queryRunner) => {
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
