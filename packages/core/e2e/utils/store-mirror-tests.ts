import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import {
    Channel,
    CustomerPool,
    Market,
    migrateChannelsToStores,
    SalesChannel,
    Store,
    TransactionalConnection,
} from '@vendure/core';
import { ensureStoreMirrorInSync } from '@vendure/core/dist/migration-utils/v4_0_stores_mirror';
import { findStoreMirrorDrift } from '@vendure/core/dist/service/helpers/store-mirror/store-mirror';
import { SimpleGraphQLClient, TestServer } from '@vendure/testing';
import { DataSource } from 'typeorm';
import { expect, it, vi } from 'vitest';

import {
    createChannelDocument,
    deleteChannelDocument,
    getCountryListDocument,
    getZonesDocument,
    updateChannelDocument,
    updateCountryDocument,
} from '../graphql/shared-definitions';

/**
 * The tests of the Store, Market and SalesChannel mirror of each Channel. They are shared by the
 * suites for each EntityIdStrategy, which create and init their own server (the test server's
 * cached data is named after the file that calls `init()`).
 */
export function storeMirrorTests(env: { server: TestServer; adminClient: SimpleGraphQLClient }) {
    const dataSource = (): DataSource => env.server.app.get(TransactionalConnection).rawConnection;

    async function channelByCode(code: string): Promise<Channel> {
        return dataSource()
            .getRepository(Channel)
            .findOneOrFail({
                where: { code },
                loadRelationIds: { relations: ['defaultTaxZone', 'defaultShippingZone'] },
            });
    }

    async function expectMirrorOf(code: string) {
        const channel = await channelByCode(code);
        const store = await dataSource()
            .getRepository(Store)
            .findOneOrFail({ where: { id: channel.id }, relations: { pool: true } });
        const market = await dataSource().getRepository(Market).findOneByOrFail({ id: channel.id });
        const salesChannel = await dataSource()
            .getRepository(SalesChannel)
            .findOneByOrFail({ id: channel.id });

        expect(store).toMatchObject({
            code: channel.code,
            defaultLanguageCode: channel.defaultLanguageCode,
            globalCatalog: 'ALL',
            trackInventory: channel.trackInventory,
            outOfStockThreshold: channel.outOfStockThreshold,
        });
        expect(store.pool.code).toBe('default');
        expect(market).toMatchObject({
            code: channel.code,
            currencyCode: channel.defaultCurrencyCode,
            defaultLanguageCode: channel.defaultLanguageCode,
            availableLanguageCodes: channel.availableLanguageCodes,
            pricesIncludeTax: channel.pricesIncludeTax,
            taxCountryCode: channel.taxCountryCode,
        });
        expect(String(market.storeId)).toBe(String(channel.id));
        expect(String(market.defaultTaxZoneId)).toBe(String(channel.defaultTaxZone as unknown as string));
        expect(String(market.defaultShippingZoneId)).toBe(
            String(channel.defaultShippingZone as unknown as string),
        );
        expect(salesChannel).toMatchObject({
            code: channel.code,
            token: channel.token,
            assortment: 'ALL_EXCEPT',
        });
        expect(String(salesChannel.storeId)).toBe(String(channel.id));
        expect(String(salesChannel.defaultMarketId)).toBe(String(channel.id));
        return { channel, store, market, salesChannel };
    }

    async function expectNoDrift() {
        expect(await findStoreMirrorDrift(dataSource().manager)).toEqual([]);
    }

    async function zoneIds() {
        const { zones } = await env.adminClient.query(getZonesDocument, {
            options: { sort: { name: 'ASC' } },
        });
        return zones.items.map(z => z.id);
    }

    let channelId: string;

    it('mirrors the default Channel', async () => {
        await expectMirrorOf(DEFAULT_CHANNEL_CODE);
        expect(await dataSource().getRepository(CustomerPool).count()).toBe(1);
        await expectNoDrift();
    });

    it('createChannel writes the Store, Market and SalesChannel with the Channel id', async () => {
        const [taxZoneId, shippingZoneId] = await zoneIds();
        const { createChannel } = await env.adminClient.query(createChannelDocument, {
            input: {
                code: 'mirror-channel',
                token: 'mirror-channel-token',
                defaultLanguageCode: LanguageCode.en,
                defaultCurrencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultTaxZoneId: taxZoneId,
                defaultShippingZoneId: shippingZoneId,
                taxCountryCode: 'GB',
                outOfStockThreshold: 3,
            },
        });
        if (!('id' in createChannel)) {
            throw new Error(createChannel.message);
        }
        channelId = createChannel.id;

        const { store, market } = await expectMirrorOf('mirror-channel');
        expect(market).toMatchObject({ currencyCode: 'GBP', pricesIncludeTax: true, taxCountryCode: 'GB' });
        expect(store.outOfStockThreshold).toBe(3);
        expect(await dataSource().getRepository(CustomerPool).count()).toBe(1);
        await expectNoDrift();
    });

    it('updateChannel updates the mirror', async () => {
        const [, , otherZoneId] = await zoneIds();
        const { updateChannel } = await env.adminClient.query(updateChannelDocument, {
            input: {
                id: channelId,
                code: 'mirror-channel-renamed',
                token: 'mirror-channel-token-2',
                defaultCurrencyCode: CurrencyCode.EUR,
                availableCurrencyCodes: [CurrencyCode.EUR, CurrencyCode.GBP],
                pricesIncludeTax: false,
                defaultTaxZoneId: otherZoneId,
                taxCountryCode: 'AT',
                trackInventory: false,
                outOfStockThreshold: -5,
            },
        });
        if (!('id' in updateChannel)) {
            throw new Error(updateChannel.message);
        }

        const { store, market, salesChannel } = await expectMirrorOf('mirror-channel-renamed');
        expect(store).toMatchObject({ trackInventory: false, outOfStockThreshold: -5 });
        expect(market).toMatchObject({ currencyCode: 'EUR', pricesIncludeTax: false, taxCountryCode: 'AT' });
        expect(salesChannel.token).toBe('mirror-channel-token-2');
        await expectNoDrift();
    });

    it('a country code change follows to the Market', async () => {
        const { countries } = await env.adminClient.query(getCountryListDocument, {
            options: { filter: { code: { eq: 'AT' } } },
        });
        const austriaId = countries.items[0].id;
        await env.adminClient.query(updateCountryDocument, { input: { id: austriaId, code: 'AX' } });

        const { market } = await expectMirrorOf('mirror-channel-renamed');
        expect(market.taxCountryCode).toBe('AX');
        await expectNoDrift();

        await env.adminClient.query(updateCountryDocument, { input: { id: austriaId, code: 'AT' } });
        await expectNoDrift();
    });

    it('a Store, Market and SalesChannel saved without an id do not collide with the mirrored ones', async () => {
        const pool = await dataSource().getRepository(CustomerPool).findOneByOrFail({ code: 'default' });
        const channelIds = (await dataSource().getRepository(Channel).find()).map(c => String(c.id));

        const store = await dataSource()
            .getRepository(Store)
            .save(new Store({ code: 'unmirrored-store', pool, defaultLanguageCode: LanguageCode.en }));
        const market = await dataSource()
            .getRepository(Market)
            .save(
                new Market({
                    store,
                    code: 'unmirrored-market',
                    currencyCode: CurrencyCode.USD,
                    defaultLanguageCode: LanguageCode.en,
                    availableLanguageCodes: [LanguageCode.en],
                    pricesIncludeTax: false,
                    taxCountryCode: null,
                }),
            );
        const salesChannel = await dataSource()
            .getRepository(SalesChannel)
            .save(new SalesChannel({ store, code: 'unmirrored', token: 'unmirrored-token' }));

        for (const row of [store, market, salesChannel]) {
            expect(row.id).toBeDefined();
            expect(channelIds).not.toContain(String(row.id));
        }

        // A row which mirrors no Channel is reported, but is not an error.
        const warn = vi.fn();
        const queryRunner = dataSource().createQueryRunner();
        try {
            await ensureStoreMirrorInSync(queryRunner, { synchronize: false, warn });
        } finally {
            await queryRunner.release();
        }
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain('unmirrored-store');

        await dataSource().getRepository(Store).delete(store.id);
        await expectNoDrift();
    });

    it('migrateChannelsToStores writes missing rows and corrects different ones', async () => {
        const channel = await channelByCode('mirror-channel-renamed');
        await dataSource().getRepository(SalesChannel).delete(channel.id);
        await dataSource().getRepository(Market).update(channel.id, { currencyCode: CurrencyCode.JPY });
        expect((await findStoreMirrorDrift(dataSource().manager)).map(d => [d.entity, d.kind])).toEqual([
            ['Market', 'different'],
            ['SalesChannel', 'missing'],
        ]);

        const queryRunner = dataSource().createQueryRunner();
        try {
            const result = await migrateChannelsToStores(queryRunner);
            expect(result.created).toBe(1);
            expect(result.orphaned).toEqual([]);
        } finally {
            await queryRunner.release();
        }
        await expectMirrorOf('mirror-channel-renamed');
        await expectNoDrift();
    });

    it('the startup check writes drifted rows of individual Channels and warns', async () => {
        const channel = await channelByCode('mirror-channel-renamed');
        await dataSource().getRepository(Store).update(channel.id, { code: 'drifted' });
        const warn = vi.fn();
        const queryRunner = dataSource().createQueryRunner();
        try {
            await ensureStoreMirrorInSync(queryRunner, { synchronize: false, warn });
        } finally {
            await queryRunner.release();
        }
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain(`Channel(s) ${String(channel.id)}`);
        expect(warn.mock.calls[0][0]).toContain('code is "drifted", expected "mirror-channel-renamed"');
        await expectNoDrift();
    });

    async function deleteAllMirrorRows() {
        for (const entity of [SalesChannel, Market, Store]) {
            await dataSource().getRepository(entity).createQueryBuilder().delete().execute();
        }
    }

    it('the startup check refuses a database which was never mirrored, unless synchronize is on', async () => {
        await deleteAllMirrorRows();
        const queryRunner = dataSource().createQueryRunner();
        try {
            await expect(
                ensureStoreMirrorInSync(queryRunner, { synchronize: false, warn: () => undefined }),
            ).rejects.toThrow(/No Stores, Markets or SalesChannels[\s\S]*migrateChannelsToStores\(\)/);
            await ensureStoreMirrorInSync(queryRunner, { synchronize: true, warn: () => undefined });
        } finally {
            await queryRunner.release();
        }
        await expectNoDrift();
    });

    // A server and a worker are separate processes, which can't share an in-memory sqljs database.
    it.skipIf(!process.env.DB || process.env.DB === 'sqljs')(
        'the startup checks of a server and a worker which start together both succeed',
        async () => {
            await deleteAllMirrorRows();
            const queryRunners = [dataSource().createQueryRunner(), dataSource().createQueryRunner()];
            try {
                await Promise.all(
                    queryRunners.map(queryRunner =>
                        ensureStoreMirrorInSync(queryRunner, { synchronize: true, warn: () => undefined }),
                    ),
                );
            } finally {
                await Promise.all(queryRunners.map(queryRunner => queryRunner.release()));
            }
            await expectNoDrift();
        },
    );

    it('migrateChannelsToStores writes nothing when the mirror matches', async () => {
        const queryRunner = dataSource().createQueryRunner();
        try {
            const result = await migrateChannelsToStores(queryRunner);
            expect(result).toEqual({ created: 0, updated: 0, orphaned: [] });
        } finally {
            await queryRunner.release();
        }
    });

    it('deleteChannel deletes the mirror', async () => {
        const channel = await channelByCode('mirror-channel-renamed');
        const { deleteChannel } = await env.adminClient.query(deleteChannelDocument, { id: channelId });
        expect(deleteChannel.result).toBe('DELETED');

        expect(await dataSource().getRepository(Store).findOneBy({ id: channel.id })).toBeNull();
        expect(await dataSource().getRepository(Market).findOneBy({ id: channel.id })).toBeNull();
        expect(await dataSource().getRepository(SalesChannel).findOneBy({ id: channel.id })).toBeNull();
        await expectNoDrift();
    });

    it('a Channel created after a deletion is mirrored with its own id', async () => {
        const [zoneId] = await zoneIds();
        const { createChannel } = await env.adminClient.query(createChannelDocument, {
            input: {
                code: 'mirror-channel-3',
                token: 'mirror-channel-3-token',
                defaultLanguageCode: LanguageCode.en,
                defaultCurrencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                defaultTaxZoneId: zoneId,
                defaultShippingZoneId: zoneId,
            },
        });
        if (!('id' in createChannel)) {
            throw new Error(createChannel.message);
        }
        await expectMirrorOf('mirror-channel-3');
        await expectNoDrift();
    });
}
