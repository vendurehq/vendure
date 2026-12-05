import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { Type } from '@vendure/common/lib/shared-types';
import { DataSource } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { CacheKey } from '../../../common/constants';
import { ensureConfigLoaded } from '../../../config/config-helpers';
import { AutoIncrementIdStrategy } from '../../../config/entity/auto-increment-id-strategy';
import { initializeDataSource } from '../../../connection/initialize-data-source';
import { Channel } from '../../../entity/channel/channel.entity';
import { CustomerPool } from '../../../entity/customer-pool/customer-pool.entity';
import { coreEntitiesMap } from '../../../entity/entities';
import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { setEntityIdStrategy } from '../../../entity/set-entity-id-strategy';
import { Store } from '../../../entity/store/store.entity';
import { ensureStoreMirrorInSync } from '../../../migration-utils/v4_0_stores_mirror';
import { SearchIndexItem } from '../../../plugin/default-search-plugin/entities/search-index-item.entity';

import { deleteStoreMirror, findStoreMirrorDrift, writeStoreMirror } from './store-mirror';
import { StoreMirrorInsertGuard } from './store-mirror-guard';

const entities = [...Object.values(coreEntitiesMap), SearchIndexItem] as Array<Type<any>>;

describe('store mirror', () => {
    let dataSource: DataSource;

    beforeAll(async () => {
        await ensureConfigLoaded();
        setEntityIdStrategy(new AutoIncrementIdStrategy(), entities);
        // Owned entities need the owner metadata aligned before the schema is created
        dataSource = await initializeDataSource({
            type: 'sqljs',
            entities,
            subscribers: [StoreMirrorInsertGuard],
            synchronize: true,
        });
    });

    afterAll(async () => {
        await dataSource.destroy();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    beforeEach(async () => {
        for (const entity of [SalesChannel, Market, Store, CustomerPool, Channel]) {
            await dataSource.getRepository(entity).clear();
        }
    });

    function saveChannel(code: string, input: Partial<Channel> = {}) {
        return dataSource.getRepository(Channel).save(
            new Channel({
                code,
                token: `${code}-token`,
                defaultLanguageCode: LanguageCode.en,
                availableLanguageCodes: [LanguageCode.en, LanguageCode.de],
                defaultCurrencyCode: CurrencyCode.EUR,
                availableCurrencyCodes: [CurrencyCode.EUR],
                pricesIncludeTax: true,
                taxCountryCode: 'DE',
                ...input,
            }),
        );
    }

    it('writes one Store, Market and SalesChannel per Channel with its id, on one pool', async () => {
        const a = await saveChannel('a');
        const b = await saveChannel('b', { trackInventory: false, outOfStockThreshold: -2 });

        expect(await writeStoreMirror(dataSource.manager)).toEqual({
            created: 6,
            updated: 0,
            deletedOrphans: [],
            catalogAssignmentsCopied: { products: 0, collections: 0 },
        });

        const stores = await dataSource.getRepository(Store).find({ order: { id: 'ASC' } });
        expect(stores.map(s => [s.id, s.code, s.trackInventory, s.outOfStockThreshold])).toEqual([
            [a.id, 'a', true, 0],
            [b.id, 'b', false, -2],
        ]);
        const pools = await dataSource.getRepository(CustomerPool).find();
        expect(pools.map(p => p.code)).toEqual(['default']);
        expect(stores.every(s => s.poolId === pools[0].id)).toBe(true);

        const market = await dataSource.getRepository(Market).findOneByOrFail({ id: b.id });
        expect(market).toMatchObject({
            storeId: b.id,
            code: 'b',
            currencyCode: 'EUR',
            availableLanguageCodes: ['en', 'de'],
            pricesIncludeTax: true,
            taxCountryCode: 'DE',
        });
        const salesChannel = await dataSource.getRepository(SalesChannel).findOneByOrFail({ id: b.id });
        expect(salesChannel).toMatchObject({
            storeId: b.id,
            code: 'b',
            token: 'b-token',
            defaultMarketId: b.id,
        });
        expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([]);
    });

    it('updates existing rows and only inserts missing ones', async () => {
        const a = await saveChannel('a');
        await writeStoreMirror(dataSource.manager);
        await dataSource
            .getRepository(Channel)
            .update(a.id, { code: 'a2', defaultCurrencyCode: CurrencyCode.GBP });
        await dataSource.getRepository(SalesChannel).delete(a.id);

        expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([
            {
                entity: 'Store',
                id: a.id,
                code: 'a2',
                kind: 'different',
                field: 'code',
                expected: 'a2',
                found: 'a',
            },
            {
                entity: 'Market',
                id: a.id,
                code: 'a2',
                kind: 'different',
                field: 'code',
                expected: 'a2',
                found: 'a',
            },
            {
                entity: 'Market',
                id: a.id,
                code: 'a2',
                kind: 'different',
                field: 'currencyCode',
                expected: 'GBP',
                found: 'EUR',
            },
            { entity: 'SalesChannel', id: a.id, code: 'a2', kind: 'missing' },
        ]);
        // The Store's default SalesChannel is set on the new SalesChannel, a third update
        expect(await writeStoreMirror(dataSource.manager, [a.id])).toEqual({
            created: 1,
            updated: 3,
            deletedOrphans: [],
            catalogAssignmentsCopied: { products: 0, collections: 0 },
        });
        expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([]);
    });

    it('writes nothing when the mirror already matches', async () => {
        await saveChannel('a');
        await saveChannel('b');
        await writeStoreMirror(dataSource.manager);

        expect(await writeStoreMirror(dataSource.manager)).toEqual({
            created: 0,
            updated: 0,
            deletedOrphans: [],
            catalogAssignmentsCopied: { products: 0, collections: 0 },
        });
    });

    it('deletes the mirror of a Channel, and reports rows without a Channel', async () => {
        const a = await saveChannel('a');
        const b = await saveChannel('b');
        await writeStoreMirror(dataSource.manager);

        await deleteStoreMirror(dataSource.manager, a.id);
        await dataSource.getRepository(Channel).delete(a.id);
        expect(await dataSource.getRepository(Store).count()).toBe(1);
        expect(await dataSource.getRepository(Market).count()).toBe(1);
        expect(await dataSource.getRepository(SalesChannel).count()).toBe(1);

        await dataSource.getRepository(Channel).delete(b.id);
        expect((await findStoreMirrorDrift(dataSource.manager)).map(d => [d.entity, d.id, d.kind])).toEqual([
            ['Store', b.id, 'orphaned'],
            ['Market', b.id, 'orphaned'],
            ['SalesChannel', b.id, 'orphaned'],
        ]);
    });

    it('deletes orphaned rows which hold the code or token of a Channel, and returns them', async () => {
        const a = await saveChannel('a');
        await writeStoreMirror(dataSource.manager);
        await dataSource.getRepository(Channel).delete(a.id);
        const b = await saveChannel('a');
        const warn = vi.fn();

        expect(await writeStoreMirror(dataSource.manager, [b.id], { warn })).toEqual({
            created: 3,
            updated: 0,
            deletedOrphans: [
                { entity: 'SalesChannel', id: a.id, field: 'token', value: 'a-token', channelId: b.id },
                { entity: 'Store', id: a.id, field: 'code', value: 'a', channelId: b.id },
            ],
            catalogAssignmentsCopied: { products: 0, collections: 0 },
        });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain(
            `- SalesChannel ${String(a.id)} held the token "a-token" of Channel ${String(b.id)}`,
        );
        expect(warn.mock.calls[0][0]).toContain(
            `- Store ${String(a.id)} held the code "a" of Channel ${String(b.id)}`,
        );
        // The orphaned Market goes with its Store.
        expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([]);
    });

    it('corrects the rows of another Channel which hold the code or token of the Channel', async () => {
        const a = await saveChannel('a');
        await writeStoreMirror(dataSource.manager);
        // Channel a is changed without the ChannelService, so its rows still hold 'a' and 'a-token'.
        await dataSource.getRepository(Channel).update(a.id, { code: 'a2', token: 'a2-token' });
        const b = await saveChannel('a');

        // B's three rows are created. A's Store, Market and SalesChannel are corrected (the
        // SalesChannel's code and token in one update).
        expect(await writeStoreMirror(dataSource.manager, [b.id])).toEqual({
            created: 3,
            updated: 3,
            deletedOrphans: [],
            catalogAssignmentsCopied: { products: 0, collections: 0 },
        });
        expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([]);
        expect(await dataSource.getRepository(Store).findOneByOrFail({ id: a.id })).toMatchObject({
            code: 'a2',
        });
        expect(await dataSource.getRepository(SalesChannel).findOneByOrFail({ id: b.id })).toMatchObject({
            token: 'a-token',
        });
    });

    it('rejects a Store inserted outside the mirror', async () => {
        await saveChannel('a');
        await writeStoreMirror(dataSource.manager);
        const error = /A Store can't be created on its own yet/;
        const store = { code: 'x', poolId: 1, defaultLanguageCode: LanguageCode.en };

        await expect(dataSource.getRepository(Store).save(store)).rejects.toThrow(error);
        await expect(dataSource.getRepository(Store).save(new Store(store))).rejects.toThrow(error);
        await expect(dataSource.getRepository(Store).insert(store)).rejects.toThrow(error);
        await expect(
            dataSource.createQueryBuilder().insert().into(Store).values(store).execute(),
        ).rejects.toThrow(error);
        expect(await dataSource.getRepository(Store).count()).toBe(1);
    });

    describe('Markets with ids of their own', () => {
        function saveMarket(storeId: unknown, code: string) {
            return dataSource.getRepository(Market).save(
                new Market({
                    storeId: storeId as string,
                    code,
                    currencyCode: CurrencyCode.CHF,
                    defaultLanguageCode: LanguageCode.de,
                    availableLanguageCodes: [LanguageCode.de],
                    pricesIncludeTax: true,
                }),
            );
        }

        it("sets each Store's default Market to its Channel's Market", async () => {
            const a = await saveChannel('a');
            await writeStoreMirror(dataSource.manager);
            const store = await dataSource.getRepository(Store).findOneByOrFail({ id: a.id });
            expect(String(store.defaultMarketId)).toBe(String(a.id));
        });

        it("gives a new Channel's Market another id when a Market has the Channel's id", async () => {
            const a = await saveChannel('a');
            await writeStoreMirror(dataSource.manager);
            // Takes the next id, which the next Channel takes too
            const extra = await saveMarket(a.id, 'ch');
            const b = await saveChannel('b');
            expect(String(extra.id)).toBe(String(b.id));

            await writeStoreMirror(dataSource.manager, [b.id]);

            const store = await dataSource.getRepository(Store).findOneByOrFail({ id: b.id });
            expect(String(store.defaultMarketId)).not.toBe(String(b.id));
            const market = await dataSource
                .getRepository(Market)
                .findOneByOrFail({ id: store.defaultMarketId as string });
            expect(String(market.storeId)).toBe(String(b.id));
            expect(market.code).toBe('b');
            const salesChannel = await dataSource.getRepository(SalesChannel).findOneByOrFail({ id: b.id });
            expect(String(salesChannel.defaultMarketId)).toBe(String(market.id));
            // The extra Market stays in its own Store
            expect(
                String((await dataSource.getRepository(Market).findOneByOrFail({ id: extra.id })).storeId),
            ).toBe(String(a.id));
            expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([]);
            // A context built by hand from the Channel can't know its Market's id without a query.
            // It has none, rather than the extra Market of the other Store, which has the Channel's id.
            const ctx = new RequestContext({
                apiType: 'admin',
                channel: await dataSource.getRepository(Channel).findOneByOrFail({ id: b.id }),
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
            });
            expect(String(ctx.storeId)).toBe(String(b.id));
            expect(ctx.market).toBeUndefined();
            expect(ctx.store?.defaultMarketId).toBeUndefined();
            expect(ctx.salesChannel).toBeUndefined();
            expect(() => ctx.marketId).toThrow('error.request-context-scope-not-set');
            expect(CacheKey.ActiveTaxZone_PPA(ctx, 9)).toBe(`ActiveTaxZone_PPA:${String(b.id)}::9`);

            // A Channel update writes its own Market, not the one with its id
            await dataSource.getRepository(Channel).update(b.id, { pricesIncludeTax: false });
            await writeStoreMirror(dataSource.manager, [b.id]);
            expect(
                (await dataSource.getRepository(Market).findOneByOrFail({ id: market.id })).pricesIncludeTax,
            ).toBe(false);
            expect(
                (await dataSource.getRepository(Market).findOneByOrFail({ id: extra.id })).pricesIncludeTax,
            ).toBe(true);
        });

        it('does not report a further Market of a Store as orphaned', async () => {
            const a = await saveChannel('a');
            await writeStoreMirror(dataSource.manager);
            await saveMarket(a.id, 'ch');
            expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([]);
        });

        it('reports and backfills a Store without its default Market', async () => {
            const a = await saveChannel('a');
            await writeStoreMirror(dataSource.manager);
            await dataSource.getRepository(Store).update(a.id, { defaultMarketId: null });

            const drift = await findStoreMirrorDrift(dataSource.manager);
            expect(drift).toEqual([
                expect.objectContaining({ entity: 'Store', kind: 'different', field: 'defaultMarketId' }),
            ]);
            const result = await writeStoreMirror(dataSource.manager);
            expect(result.updated).toBe(1);
            expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([]);
        });
    });

    describe('SalesChannels with ids of their own', () => {
        function saveSalesChannel(storeId: unknown, code: string) {
            return dataSource
                .getRepository(SalesChannel)
                .save(new SalesChannel({ storeId: storeId as string, code, token: `${code}-sc-token` }));
        }

        it("sets each Store's default SalesChannel to its Channel's SalesChannel", async () => {
            const a = await saveChannel('a');
            await writeStoreMirror(dataSource.manager);
            const store = await dataSource.getRepository(Store).findOneByOrFail({ id: a.id });
            expect(String(store.defaultSalesChannelId)).toBe(String(a.id));
        });

        it("gives a new Channel's SalesChannel another id when a SalesChannel has the Channel's id", async () => {
            const a = await saveChannel('a');
            await writeStoreMirror(dataSource.manager);
            // Takes the next id, which the next Channel takes too
            const extra = await saveSalesChannel(a.id, 'app');
            const b = await saveChannel('b');
            expect(String(extra.id)).toBe(String(b.id));

            await writeStoreMirror(dataSource.manager, [b.id]);

            const store = await dataSource.getRepository(Store).findOneByOrFail({ id: b.id });
            expect(String(store.defaultSalesChannelId)).not.toBe(String(b.id));
            const own = await dataSource
                .getRepository(SalesChannel)
                .findOneByOrFail({ id: store.defaultSalesChannelId as string });
            expect(own).toMatchObject({ code: 'b', token: 'b-token' });
            expect(String(own.storeId)).toBe(String(b.id));
            expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([]);

            // A Channel update writes its own SalesChannel, not the one with its id
            await dataSource.getRepository(Channel).update(b.id, { token: 'b2-token' });
            await writeStoreMirror(dataSource.manager, [b.id]);
            expect((await dataSource.getRepository(SalesChannel).findOneByOrFail({ id: own.id })).token).toBe(
                'b2-token',
            );
            expect(
                (await dataSource.getRepository(SalesChannel).findOneByOrFail({ id: extra.id })).token,
            ).toBe('app-sc-token');
        });

        it('does not report a further SalesChannel of a Store as orphaned, nor delete it', async () => {
            const a = await saveChannel('a');
            await writeStoreMirror(dataSource.manager);
            await saveSalesChannel(a.id, 'app');
            expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([]);
            await writeStoreMirror(dataSource.manager);
            expect(await dataSource.getRepository(SalesChannel).count()).toBe(2);
        });

        it('reports and backfills a Store without its default SalesChannel', async () => {
            const a = await saveChannel('a');
            await writeStoreMirror(dataSource.manager);
            await dataSource.getRepository(Store).update(a.id, { defaultSalesChannelId: null });

            expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([
                expect.objectContaining({
                    entity: 'Store',
                    kind: 'different',
                    field: 'defaultSalesChannelId',
                }),
            ]);
            expect((await writeStoreMirror(dataSource.manager)).updated).toBe(1);
            expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([]);
        });
    });

    it('names the Channels when the startup check fails to write their rows after a retry', async () => {
        await saveChannel('a');
        await writeStoreMirror(dataSource.manager);
        const b = await saveChannel('b');
        const conflict = Object.assign(new Error('duplicate key value violates unique constraint'), {
            code: '23505',
        });
        const transaction = vi.spyOn(dataSource, 'transaction').mockRejectedValue(conflict);
        const queryRunner = dataSource.createQueryRunner();
        const warn = vi.fn();

        try {
            await expect(ensureStoreMirrorInSync(queryRunner, { synchronize: false, warn })).rejects.toThrow(
                new RegExp(
                    `Could not write the Store, Market or SalesChannel of Channel\\(s\\) ${String(b.id)}: ` +
                        'duplicate key value violates unique constraint',
                ),
            );
        } finally {
            await queryRunner.release();
        }
        expect(transaction).toHaveBeenCalledTimes(2);
        expect(warn).not.toHaveBeenCalled();
    });

    it('the startup check names the tables which do not exist yet', async () => {
        await saveChannel('a');
        const queryRunner = dataSource.createQueryRunner();
        const storeTable = dataSource.getMetadata(Store).tablePath;
        vi.spyOn(queryRunner, 'hasTable').mockImplementation(table => Promise.resolve(table !== storeTable));

        try {
            await expect(
                ensureStoreMirrorInSync(queryRunner, { synchronize: false, warn: vi.fn() }),
            ).rejects.toThrow(
                `The table(s) ${storeTable} of the Store, Market, SalesChannel and CustomerPool`,
            );
        } finally {
            await queryRunner.release();
        }
    });
});
