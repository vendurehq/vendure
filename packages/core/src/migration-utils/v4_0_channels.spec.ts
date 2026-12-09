import { DefaultNamingStrategy, QueryRunner } from 'typeorm';
import { describe, expect, it } from 'vitest';

import { isV3ChannelSchema, migrateChannelsFromV3, PluginEntityMapping } from './v4_0_channels';

class BuyerAccount {}

/** A QueryRunner which knows the given entities and tables, and fails on any query. */
function fakeQueryRunner(tables: string[] = []): QueryRunner {
    return {
        connection: {
            entityMetadatas: [
                { target: BuyerAccount, tableName: 'buyer_account', tableNameWithoutPrefix: 'buyer_account' },
            ],
            driver: { escape: (name: string) => `"${name}"`, options: {} },
            options: {},
            namingStrategy: new DefaultNamingStrategy(),
        },
        hasTable: (name: string) => Promise.resolve(tables.includes(name)),
        query: () => Promise.reject(new Error('no queries expected')),
    } as unknown as QueryRunner;
}

describe('migrateChannelsFromV3()', () => {
    const migrate = (entities: PluginEntityMapping) =>
        migrateChannelsFromV3(fakeQueryRunner(), { entities, log: { info: () => 0, warn: () => 0 } });

    it('refuses an entity without a shape, before it writes anything', async () => {
        await expect(migrate({ BuyerAccount: null })).rejects.toThrow(
            'the plugin entity "BuyerAccount" has no v4 shape in the entity mapping',
        );
    });

    it('refuses an unknown shape', async () => {
        await expect(migrate({ BuyerAccount: 'Global' as any })).rejects.toThrow(
            'the plugin entity "BuyerAccount" has the unknown shape "Global"',
        );
    });

    it('refuses an entity which the connection does not have', async () => {
        await expect(migrate({ Wishlist: 'Child' })).rejects.toThrow(
            'the entity mapping names "Wishlist", which is not an entity of this connection',
        );
    });

    it('accepts an entry with the name of the v3 join table', async () => {
        await expect(
            migrate({ BuyerAccount: { shape: 'StoreAware', channelJoinTable: 'buyer_channels' } }),
        ).rejects.toThrow('previewChannelsMigration: the database has no channel table.');
    });

    it('refuses a mapped entity without its v3 join table while the v3 tables exist', async () => {
        await expect(
            migrateChannelsFromV3(fakeQueryRunner(['product_variant_channels_channel']), {
                entities: { BuyerAccount: 'StoreAware' },
                log: { info: () => 0, warn: () => 0 },
            }),
        ).rejects.toThrow('the plugin entity "BuyerAccount" has no v3 join table');
    });

    it.each(['PoolScoped', 'Child', 'StoreAware', 'StoreRecord', 'Owned'] as const)(
        'accepts the shape %s, and goes on to the preview',
        async shape => {
            await expect(migrate({ BuyerAccount: shape })).rejects.toThrow(
                'previewChannelsMigration: the database has no channel table.',
            );
        },
    );
});

describe('isV3ChannelSchema()', () => {
    it('is true with a channel table and no store table', async () => {
        expect(await isV3ChannelSchema(fakeQueryRunner(['channel']))).toBe(true);
    });

    it('is false on a v4 database and on an empty one', async () => {
        expect(await isV3ChannelSchema(fakeQueryRunner(['channel', 'store']))).toBe(false);
        expect(await isV3ChannelSchema(fakeQueryRunner([]))).toBe(false);
    });
});
