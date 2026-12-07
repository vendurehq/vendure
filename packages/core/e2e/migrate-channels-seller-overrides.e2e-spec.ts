import { PaymentMethod } from '@vendure/core';
import { CONNECTED_PAYMENT_METHOD_CODE } from 'dev-server/example-plugins/multivendor-plugin/constants';
import { describe, expect } from 'vitest';

import { testConfig } from '../../../e2e-common/test-config';

import { multivendor } from './fixtures/v3-channels/multivendor';
import { channelsMigrationSuite } from './utils/channels-migration-suite';
import { withoutForeignKeyChecks } from './utils/channels-v3';

const overrides = { ...multivendor, name: 'multivendor_overrides' };
const keptStore = { ...multivendor, name: 'multivendor_kept_store' };

describe('migrateChannelsFromV3() with Seller Channels which detection does not decide', () => {
    channelsMigrationSuite(
        [overrides, keptStore],
        testConfig(),
        {
            multivendor_overrides: result => {
                // Detection still runs, and the preview lists its result next to the override
                expect(result.preview.sellerChannels.map(c => [c.code, c.detectedKind, c.kind])).toEqual([
                    ['bobs-parts', 'seller', 'seller-and-store'],
                    ['alices-wares', 'seller-and-store', 'store'],
                ]);
                expect(result.steps.sellerChannels?.converted).toEqual(['bobs-parts']);
                expect(result.steps.sellerChannels?.removedStores).toEqual([]);
                expect(result.after.stores).toBe(result.preview.before.channels);
            },
            multivendor_kept_store: result => {
                // The Store of bobs-parts owns a payment method, which a Seller can't own
                expect(result.steps.sellerChannels?.removedStores).toEqual([]);
                expect(result.steps.sellerChannels?.keptStores).toEqual([
                    { code: 'bobs-parts', tables: ['payment_method'] },
                ]);
                // The kept Store is not counted: bobs-parts is still a pure Seller
                expect(result.after.stores).toBe(result.preview.before.channels - 1);
            },
        },
        {
            multivendor_overrides: {
                sellerChannels: { 'bobs-parts': 'seller-and-store', 'alices-wares': 'store' },
            },
            multivendor_kept_store: {
                beforeMigrate: async (queryRunner, loaded) => {
                    const manager = queryRunner.manager;
                    const connected = await manager
                        .getRepository(PaymentMethod)
                        .findOneByOrFail({ code: CONNECTED_PAYMENT_METHOD_CODE });
                    // The rewound data keeps the Store ids, whose Stores the migration writes again
                    await withoutForeignKeyChecks(queryRunner, async () => {
                        await manager
                            .createQueryBuilder()
                            .insert()
                            .into(PaymentMethod)
                            .values({
                                code: 'bobs-parts-payment',
                                enabled: true,
                                handler: connected.handler,
                                checker: null as never,
                                ownerStoreId: loaded.channels['bobs-parts'].id.replace(/^T_/, ''),
                                ownerSellerId: null,
                            })
                            .execute();
                    });
                },
            },
        },
    );
});
