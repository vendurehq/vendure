import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import {
    AdministratorService,
    Channel,
    ChannelService,
    CustomerPool,
    GlobalSettingsService,
    Logger,
    Market,
    migrateChannelsToStores,
    PriceList,
    Promotion,
    RequestContextService,
    RoleService,
    SalesChannel,
    SellerService,
    ShippingMethod,
    ShippingMethodService,
    StockLocation,
    StockLocationService,
    Store,
    StoreGlobalCatalog,
    TaxRateService,
    TransactionalConnection,
    ZoneService,
} from '@vendure/core';
import { ensureStoreMirrorInSync } from '@vendure/core/dist/migration-utils/v4_0_stores_mirror';
import {
    deleteStoreMirror,
    findStoreMirrorDrift,
    writeStoreMirror,
} from '@vendure/core/dist/service/helpers/store-mirror/store-mirror';
import { SimpleGraphQLClient, TestServer } from '@vendure/testing';
import { DataSource } from 'typeorm';
import { expect, it, vi } from 'vitest';

import {
    createChannelDocument,
    deleteChannelDocument,
    getChannelsDocument,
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
            // The first Store of a new install sells the whole global catalog
            globalCatalog: code === DEFAULT_CHANNEL_CODE ? 'ALL' : 'SELECTED',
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

    // The single-Store rule: with one Store, a context which names no Store gets it
    it('RequestContextService.create() without a Channel gives a global context with the only Store', async () => {
        const requestContextService = env.server.app.get(RequestContextService);
        const defaultChannel = await channelByCode(DEFAULT_CHANNEL_CODE);
        expect(await env.server.app.get(ChannelService).getStoreCount()).toBe(1);

        for (const ctx of [
            await requestContextService.create({ apiType: 'admin' }),
            await requestContextService.create({ apiType: 'admin', isGlobal: true }),
        ]) {
            expect(ctx.isGlobal).toBe(true);
            expect(String(ctx.storeId)).toBe(String(defaultChannel.id));
            expect(String(ctx.marketId)).toBe(String(defaultChannel.id));
            expect(String(ctx.salesChannelId)).toBe(String(defaultChannel.id));
            expect(ctx.store?.code).toBe(DEFAULT_CHANNEL_CODE);
            expect(ctx.pool?.code).toBe('default');
        }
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

    it('with several Stores, only a context created as global has no Store', async () => {
        const requestContextService = env.server.app.get(RequestContextService);
        const defaultChannel = await channelByCode(DEFAULT_CHANNEL_CODE);
        // The Store count cache was cleared when the Channel was created
        expect(await env.server.app.get(ChannelService).getStoreCount()).toBe(2);

        // TODO(v4-channels P11-2): global-default-store fallback; a global context will have no Store
        const fallback = await requestContextService.create({ apiType: 'admin' });
        expect(fallback.isGlobal).toBe(true);
        expect(String(fallback.storeId)).toBe(String(defaultChannel.id));

        const global = await requestContextService.create({ apiType: 'admin', isGlobal: true });
        expect(global.isGlobal).toBe(true);
        expect(global.store).toBeUndefined();
        expect(() => global.storeId).toThrow('error.request-context-global-without-store');

        const inStore = await requestContextService.create({
            apiType: 'admin',
            channelOrToken: 'mirror-channel-token',
        });
        expect(inStore.isGlobal).toBe(false);
        expect(String(inStore.storeId)).toBe(String((await channelByCode('mirror-channel')).id));
    });

    // TODO(v4-channels P11-2) global-default-store fallback: goes with the fallback
    it('the startup steps with several Stores do not use the deprecated fallback', async () => {
        const app = env.server.app;
        const requestContextService = app.get(RequestContextService);
        // The fallback is logged once per process, and the test above has used it
        (requestContextService as any).loggedFallbacks.clear();
        const warn = vi.spyOn(Logger, 'warn');
        const fallbackWarnings = () =>
            warn.mock.calls.filter(([message]) => String(message).includes('fallback is deprecated'));
        try {
            // The steps of InitializerService.onModuleInit() which create a context
            await app.get(ZoneService).initZones();
            await app.get(GlobalSettingsService).initGlobalSettings();
            await app.get(SellerService).initSellers();
            await app.get(ChannelService).initChannels();
            await app.get(RoleService).initRoles();
            await app.get(AdministratorService).initAdministrators();
            await app.get(ShippingMethodService).initShippingMethods();
            await app.get(TaxRateService).initTaxRates();
            await app.get(StockLocationService).initStockLocations();
            expect(fallbackWarnings()).toEqual([]);

            // The spy sees the warning when the fallback is used
            await requestContextService.create({ apiType: 'admin' });
            expect(fallbackWarnings().length).toBe(1);
        } finally {
            warn.mockRestore();
        }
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

    it('a Store can not be inserted outside the mirror, and a Market or SalesChannel can', async () => {
        const pool = await dataSource().getRepository(CustomerPool).findOneByOrFail({ code: 'default' });
        const store = await dataSource()
            .getRepository(Store)
            .findOneByOrFail({ code: 'mirror-channel-renamed' });
        const message = /A Store can't be created on its own yet/;

        await expect(
            dataSource()
                .getRepository(Store)
                .save(new Store({ code: 'unmirrored-store', pool, defaultLanguageCode: LanguageCode.en })),
        ).rejects.toThrow(message);
        // A Market needn't have its Channel's id: it is a further Market of the Store. One in a
        // currency of the Store's other Markets needs no further base PriceList.
        const { currencyCode } = await dataSource().getRepository(Market).findOneByOrFail({ id: store.id });
        const market = await dataSource()
            .getRepository(Market)
            .save(
                new Market({
                    store,
                    code: 'unmirrored-market',
                    currencyCode,
                    defaultLanguageCode: LanguageCode.en,
                    availableLanguageCodes: [LanguageCode.en],
                    pricesIncludeTax: false,
                    taxCountryCode: null,
                }),
            );
        await expectNoDrift();
        await dataSource().getRepository(Market).delete(market.id);
        // Nor a SalesChannel: it is a further SalesChannel of the Store
        const salesChannel = await dataSource()
            .getRepository(SalesChannel)
            .save(new SalesChannel({ store, code: 'unmirrored', token: 'unmirrored-token' }));
        await expectNoDrift();
        await dataSource().getRepository(SalesChannel).delete(salesChannel.id);
        // Plain objects and query-builder inserts are rejected too.
        const plainStore = { code: 'unmirrored-store', pool, defaultLanguageCode: LanguageCode.en };
        await expect(dataSource().getRepository(Store).save(plainStore)).rejects.toThrow(message);
        await expect(dataSource().getRepository(Store).insert(plainStore)).rejects.toThrow(message);
        await expect(
            dataSource().createQueryBuilder().insert().into(Store).values(plainStore).execute(),
        ).rejects.toThrow(message);
        await expectNoDrift();
    });

    async function createTestChannel(code: string, token: string) {
        const [zoneId] = await zoneIds();
        const { createChannel } = await env.adminClient.query(createChannelDocument, {
            input: {
                code,
                token,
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
        return createChannel;
    }

    it('a Channel deleted without the ChannelService leaves rows which a new Channel with its code and token replaces', async () => {
        await createTestChannel('orphan-channel', 'orphan-token');
        const orphanId = (await channelByCode('orphan-channel')).id;
        await dataSource().getRepository(Channel).delete(orphanId);

        // The rows without a Channel are reported, but are not an error.
        const warn = vi.fn();
        const queryRunner = dataSource().createQueryRunner();
        try {
            await ensureStoreMirrorInSync(queryRunner, { synchronize: false, warn });
        } finally {
            await queryRunner.release();
        }
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain('("orphan-channel") has no Channel');

        // The new Channel takes the code and the token which the orphaned rows still hold.
        await createTestChannel('orphan-channel', 'orphan-token');
        const { channel } = await expectMirrorOf('orphan-channel');
        expect(String(channel.id)).not.toBe(String(orphanId));
        expect(await dataSource().getRepository(Store).findOneBy({ id: orphanId })).toBeNull();
        expect(await dataSource().getRepository(Market).findOneBy({ storeId: orphanId })).toBeNull();
        expect(await dataSource().getRepository(SalesChannel).findOneBy({ id: orphanId })).toBeNull();
        await expectNoDrift();

        await env.adminClient.query(deleteChannelDocument, { id: await apiChannelId('orphan-channel') });
    });

    it('a rename chain and a token swap between Channels are written', async () => {
        await createTestChannel('chain-low', 'chain-low-token');
        await createTestChannel('chain-high', 'chain-high-token');
        const low = await channelByCode('chain-low');
        const high = await channelByCode('chain-high');
        // Written without the ChannelService: the lower id takes the code which the higher id gives
        // up, and the two swap tokens.
        const channels = dataSource().getRepository(Channel);
        await channels.update(high.id, { code: 'chain-x' });
        await channels.update(low.id, { code: 'chain-high' });
        await channels.update(low.id, { token: 'chain-swap' });
        await channels.update(high.id, { token: 'chain-low-token' });
        await channels.update(low.id, { token: 'chain-high-token' });

        const queryRunner = dataSource().createQueryRunner();
        try {
            const result = await migrateChannelsToStores(queryRunner);
            // Store, Market and SalesChannel of each Channel
            expect(result).toEqual({
                created: 0,
                updated: 6,
                deletedOrphans: [],
                orphaned: [],
                catalogAssignmentsCopied: { products: 0, collections: 0 },
                basePriceLists: { created: 0, updated: 0 },
            });
        } finally {
            await queryRunner.release();
        }
        const lowMirror = await expectMirrorOf('chain-high');
        const highMirror = await expectMirrorOf('chain-x');
        expect(String(lowMirror.store.id)).toBe(String(low.id));
        expect(lowMirror.salesChannel.token).toBe('chain-high-token');
        expect(highMirror.salesChannel.token).toBe('chain-low-token');
        await expectNoDrift();

        for (const code of ['chain-high', 'chain-x']) {
            await env.adminClient.query(deleteChannelDocument, { id: await apiChannelId(code) });
        }
    });

    it('a Channel can take a code or token which the out-of-date rows of another Channel hold', async () => {
        await createTestChannel('stale-a', 'stale-a-token');
        const a = await channelByCode('stale-a');
        // Written without the ChannelService, so A's rows still hold 'stale-a' and 'stale-a-token'.
        await dataSource().getRepository(Channel).update(a.id, { code: 'stale-a2', token: 'stale-a2-token' });

        await createTestChannel('stale-a', 'stale-b-token');
        await expectMirrorOf('stale-a');
        const aMirror = await expectMirrorOf('stale-a2');
        expect(String(aMirror.store.id)).toBe(String(a.id));
        await expectNoDrift();

        // A's SalesChannel still holds 'stale-a2-token' when B takes it.
        await dataSource().getRepository(Channel).update(a.id, { token: 'stale-a3-token' });
        const { updateChannel } = await env.adminClient.query(updateChannelDocument, {
            input: { id: await apiChannelId('stale-a'), token: 'stale-a2-token' },
        });
        expect(updateChannel).toMatchObject({ token: 'stale-a2-token' });
        const bMirror = await expectMirrorOf('stale-a');
        expect(bMirror.salesChannel.token).toBe('stale-a2-token');
        expect((await expectMirrorOf('stale-a2')).salesChannel.token).toBe('stale-a3-token');
        await expectNoDrift();

        for (const code of ['stale-a', 'stale-a2']) {
            await env.adminClient.query(deleteChannelDocument, { id: await apiChannelId(code) });
        }
    });

    /** The id of a Channel as the Admin API encodes it. */
    async function apiChannelId(code: string): Promise<string> {
        const { channels } = await env.adminClient.query(getChannelsDocument);
        const channel = channels.items.find(c => c.code === code);
        if (!channel) {
            throw new Error(`No Channel with the code "${code}"`);
        }
        return channel.id;
    }

    it('migrateChannelsToStores writes missing rows and corrects different ones', async () => {
        const channel = await channelByCode('mirror-channel-renamed');
        await dataSource().getRepository(SalesChannel).delete(channel.id);
        await dataSource().getRepository(Market).update(channel.id, { currencyCode: CurrencyCode.JPY });
        expect((await findStoreMirrorDrift(dataSource().manager)).map(d => [d.entity, d.kind])).toEqual([
            ['Market', 'different'],
            ['SalesChannel', 'missing'],
            ['PriceList', 'missing'],
        ]);

        const queryRunner = dataSource().createQueryRunner();
        try {
            const result = await migrateChannelsToStores(queryRunner);
            // The Market, and the Store, whose default SalesChannel is the new one
            expect(result).toEqual({
                created: 1,
                updated: 2,
                deletedOrphans: [],
                orphaned: [],
                catalogAssignmentsCopied: { products: 0, collections: 0 },
                basePriceLists: { created: 0, updated: 0 },
            });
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
        // A Store's PriceLists go with it, and are written again with it.
        // A v3 database has no owners, which would also keep the Stores from being deleted.
        for (const entity of [StockLocation, Promotion, ShippingMethod]) {
            await dataSource()
                .getRepository(entity)
                .createQueryBuilder()
                .update()
                .set({ ownerStoreId: null })
                .execute();
        }
        for (const entity of [PriceList, SalesChannel, Market, Store]) {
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
            expect(result).toEqual({
                created: 0,
                updated: 0,
                deletedOrphans: [],
                orphaned: [],
                catalogAssignmentsCopied: { products: 0, collections: 0 },
                basePriceLists: { created: 0, updated: 0 },
            });
        } finally {
            await queryRunner.release();
        }
    });

    it('deleteChannel deletes the mirror', async () => {
        const channel = await channelByCode('mirror-channel-renamed');
        const { deleteChannel } = await env.adminClient.query(deleteChannelDocument, { id: channelId });
        expect(deleteChannel.result).toBe('DELETED');

        expect(await dataSource().getRepository(Store).findOneBy({ id: channel.id })).toBeNull();
        expect(await dataSource().getRepository(Market).findOneBy({ storeId: channel.id })).toBeNull();
        expect(await dataSource().getRepository(SalesChannel).findOneBy({ id: channel.id })).toBeNull();
        await expectNoDrift();
        // The Store count cache was cleared when the Channel was deleted
        expect(await env.server.app.get(ChannelService).getStoreCount()).toBe(1);
        const ctx = await env.server.app
            .get(RequestContextService)
            .create({ apiType: 'admin', isGlobal: true });
        expect(ctx.store?.code).toBe(DEFAULT_CHANNEL_CODE);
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

    it('ChannelService.create without a transaction writes the mirror', async () => {
        // The service takes database ids, not the ids which the Admin API encodes.
        const zoneId = (await channelByCode(DEFAULT_CHANNEL_CODE)).defaultTaxZone as unknown as string;
        const ctx = await env.server.app.get(RequestContextService).create({ apiType: 'admin' });
        const result = await env.server.app.get(ChannelService).create(ctx, {
            code: 'no-transaction',
            token: 'no-transaction-token',
            defaultLanguageCode: LanguageCode.en,
            defaultCurrencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultTaxZoneId: zoneId,
            defaultShippingZoneId: zoneId,
        });
        expect('id' in result).toBe(true);
        await expectMirrorOf('no-transaction');
        await expectNoDrift();
    });

    it('updateChannel leaves the mirror alone when no mirrored field is in the input', async () => {
        const channel = await channelByCode('no-transaction');
        // A stale row, which only an update of a mirrored field corrects.
        await dataSource().getRepository(Market).update(channel.id, { currencyCode: CurrencyCode.JPY });
        const id = await apiChannelId('no-transaction');

        // The currencies also decide the Store's base PriceLists, so the update writes the mirror.
        await env.adminClient.query(updateChannelDocument, {
            input: { id, availableCurrencyCodes: [CurrencyCode.USD, CurrencyCode.EUR] },
        });
        await expectNoDrift();
        await dataSource().getRepository(Market).update(channel.id, { currencyCode: CurrencyCode.JPY });

        await env.adminClient.query(updateChannelDocument, { input: { id, customFields: {} } });
        // The Market's new currency has no base PriceList
        expect((await findStoreMirrorDrift(dataSource().manager)).map(d => [d.entity, d.field])).toEqual([
            ['Market', 'currencyCode'],
            ['PriceList', undefined],
        ]);

        await env.adminClient.query(updateChannelDocument, { input: { id, pricesIncludeTax: true } });
        await expectMirrorOf('no-transaction');
        await expectNoDrift();
        await env.adminClient.query(deleteChannelDocument, { id });
    });

    it.skipIf(!process.env.DB || process.env.DB === 'sqljs')(
        'a server and a worker which start together on a new database both create the default Channel',
        async () => {
            const channels = dataSource().getRepository(Channel);
            const original = await channelByCode(DEFAULT_CHANNEL_CODE);
            // Without a default Channel, as on a new database. Its rows keep the default code and
            // token, which the new default Channel takes.
            await channels.update(original.id, { code: 'race-original', token: 'race-original-token' });
            // The private method which ChannelService.initChannels() calls on startup.
            const channelService: { ensureDefaultChannelExists(): Promise<void> } =
                env.server.app.get(ChannelService);
            const queryRunner = dataSource().createQueryRunner();
            try {
                await Promise.all([
                    channelService.ensureDefaultChannelExists(),
                    channelService.ensureDefaultChannelExists(),
                    // A third process's startup check never sees the new Channel without its rows.
                    ensureStoreMirrorInSync(queryRunner, { synchronize: false, warn: () => undefined }),
                ]);
                const { channel } = await expectMirrorOf(DEFAULT_CHANNEL_CODE);
                expect(String(channel.id)).not.toBe(String(original.id));
                expect(await channels.countBy({ code: DEFAULT_CHANNEL_CODE })).toBe(1);
                await expectMirrorOf('race-original');
                await expectNoDrift();
            } finally {
                await queryRunner.release();
                const created = await channels.findOneBy({ code: DEFAULT_CHANNEL_CODE });
                if (created) {
                    await deleteStoreMirror(dataSource().manager, created.id);
                    await channels.delete(created.id);
                }
                await channels.update(original.id, { code: DEFAULT_CHANNEL_CODE, token: original.token });
                await writeStoreMirror(dataSource().manager, [original.id]);
                // A Store which the mirror creates again starts with SELECTED. The original was
                // the first Store of the new install.
                await dataSource()
                    .getRepository(Store)
                    .update(original.id, { globalCatalog: StoreGlobalCatalog.ALL });
            }
            await expectMirrorOf(DEFAULT_CHANNEL_CODE);
            await expectNoDrift();
        },
    );
}
