import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { DataSource } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ensureConfigLoaded } from '../config/config-helpers';
import { AutoIncrementIdStrategy } from '../config/entity/auto-increment-id-strategy';
import { initializeDataSource } from '../connection/initialize-data-source';
import { CustomerPool } from '../entity/customer-pool/customer-pool.entity';
import { coreEntitiesMap } from '../entity/entities';
import { Market } from '../entity/market/market.entity';
import { PriceListTarget } from '../entity/price-list/price-list-target.entity';
import { PriceList } from '../entity/price-list/price-list.entity';
import { SalesChannel } from '../entity/sales-channel/sales-channel.entity';
import { setEntityIdStrategy } from '../entity/set-entity-id-strategy';
import { Store } from '../entity/store/store.entity';
import { searchIndexEntities } from '../plugin/default-search-plugin/entities/search-index-entities';

import { deleteStoreMirror, findStoreMirrorDrift, writeStoreMirror } from './store-mirror';
import { checkV4DataMigrations } from './v4_0_data_migration_checks';
import { assertStoreMirrorWritten, writeStoresOfNewChannels } from './v4_0_stores_mirror';

const entities = [...Object.values(coreEntitiesMap), ...searchIndexEntities] as Array<Type<any>>;

describe('store mirror', () => {
    let dataSource: DataSource;

    beforeAll(async () => {
        await ensureConfigLoaded();
        setEntityIdStrategy(new AutoIncrementIdStrategy(), entities);
        // Owned entities need the owner metadata aligned before the schema is created
        dataSource = await initializeDataSource({
            type: 'sqljs',
            entities,

            synchronize: true,
        });
        // The v3 channel table, which the mirror reads with SQL: no entity maps it any more
        await dataSource.query(
            `CREATE TABLE "channel" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
             "code" varchar NOT NULL, "token" varchar NOT NULL, "defaultLanguageCode" varchar NOT NULL,
             "availableLanguageCodes" text, "defaultCurrencyCode" varchar NOT NULL,
             "availableCurrencyCodes" text, "pricesIncludeTax" boolean NOT NULL DEFAULT (0),
             "taxCountryCode" varchar, "trackInventory" boolean NOT NULL DEFAULT (1),
             "outOfStockThreshold" integer NOT NULL DEFAULT (0), "defaultTaxZoneId" integer,
             "defaultShippingZoneId" integer)`,
        );
    });

    afterAll(async () => {
        await dataSource.destroy();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    beforeEach(async () => {
        for (const entity of [PriceListTarget, PriceList, SalesChannel, Market, Store, CustomerPool]) {
            await dataSource.getRepository(entity).clear();
        }
        await dataSource.query('DELETE FROM "channel"');
    });

    interface ChannelRow {
        code: string;
        token: string;
        defaultLanguageCode: LanguageCode;
        availableLanguageCodes: LanguageCode[];
        defaultCurrencyCode: CurrencyCode;
        availableCurrencyCodes: CurrencyCode[];
        pricesIncludeTax: boolean;
        taxCountryCode: string | null;
        trackInventory: boolean;
        outOfStockThreshold: number;
    }

    function toColumnValue(value: unknown): unknown {
        return Array.isArray(value) ? value.join(',') : typeof value === 'boolean' ? Number(value) : value;
    }

    /** Inserts a row of the v3 channel table. */
    async function saveChannel(code: string, input: Partial<ChannelRow> = {}) {
        const row: ChannelRow = {
            code,
            token: `${code}-token`,
            defaultLanguageCode: LanguageCode.en,
            availableLanguageCodes: [LanguageCode.en, LanguageCode.de],
            defaultCurrencyCode: CurrencyCode.EUR,
            availableCurrencyCodes: [CurrencyCode.EUR],
            pricesIncludeTax: true,
            taxCountryCode: 'DE',
            trackInventory: true,
            outOfStockThreshold: 0,
            ...input,
        };
        const columns = Object.keys(row);
        await dataSource.query(
            `INSERT INTO "channel" (${columns.map(c => `"${c}"`).join(', ')})
             VALUES (${columns.map(() => '?').join(', ')})`,
            Object.values(row).map(toColumnValue),
        );
        const [{ id }] = await dataSource.query('SELECT MAX("id") AS "id" FROM "channel"');
        return { id: id as number, ...row };
    }

    async function updateChannel(id: number | string, input: Partial<ChannelRow>) {
        const columns = Object.keys(input);
        await dataSource.query(
            `UPDATE "channel" SET ${columns.map(c => `"${c}" = ?`).join(', ')} WHERE "id" = ?`,
            [...Object.values(input).map(toColumnValue), id],
        );
    }

    async function deleteChannel(id: number | string) {
        await dataSource.query('DELETE FROM "channel" WHERE "id" = ?', [id]);
    }

    it('writes one Store, Market and SalesChannel per Channel with its id, on one pool', async () => {
        const a = await saveChannel('a');
        const b = await saveChannel('b', { trackInventory: false, outOfStockThreshold: -2 });

        expect(await writeStoreMirror(dataSource.manager)).toEqual({
            created: 6,
            updated: 0,
            deletedOrphans: [],
            catalogAssignmentsCopied: { products: 0, collections: 0 },
            basePriceLists: { created: 2, updated: 0 },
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
        await updateChannel(a.id, { code: 'a2', defaultCurrencyCode: CurrencyCode.GBP });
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
            // EUR is still one of the Channel's currencies, so it gets a Market of its own. The GBP
            // base list follows once the Market has the currency.
            { entity: 'Market', id: a.id, code: 'a2', kind: 'missing', currencyCode: 'EUR' },
        ]);
        // The Store's default SalesChannel is set on the new SalesChannel, a third update
        expect(await writeStoreMirror(dataSource.manager, [a.id])).toEqual({
            created: 2,
            updated: 3,
            deletedOrphans: [],
            catalogAssignmentsCopied: { products: 0, collections: 0 },
            basePriceLists: { created: 1, updated: 0 },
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
            basePriceLists: { created: 0, updated: 0 },
        });
    });

    it('deletes the mirror of a Channel, and reports rows without a Channel', async () => {
        const a = await saveChannel('a');
        const b = await saveChannel('b');
        await writeStoreMirror(dataSource.manager);

        await deleteStoreMirror(dataSource.manager, a.id);
        await deleteChannel(a.id);
        expect(await dataSource.getRepository(Store).count()).toBe(1);
        expect(await dataSource.getRepository(Market).count()).toBe(1);
        expect(await dataSource.getRepository(SalesChannel).count()).toBe(1);
        // The Store's base list goes with it.
        expect((await dataSource.getRepository(PriceList).find()).map(l => l.ownerStoreId)).toEqual([b.id]);

        await deleteChannel(b.id);
        expect((await findStoreMirrorDrift(dataSource.manager)).map(d => [d.entity, d.id, d.kind])).toEqual([
            ['Store', b.id, 'orphaned'],
            ['Market', b.id, 'orphaned'],
            ['SalesChannel', b.id, 'orphaned'],
        ]);
    });

    it('deletes orphaned rows which hold the code or token of a Channel, and returns them', async () => {
        const a = await saveChannel('a');
        await writeStoreMirror(dataSource.manager);
        await deleteChannel(a.id);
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
            basePriceLists: { created: 1, updated: 0 },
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
        await updateChannel(a.id, { code: 'a2', token: 'a2-token' });
        const b = await saveChannel('a');

        // B's three rows are created. A's Store, Market and SalesChannel are corrected (the
        // SalesChannel's code and token in one update).
        expect(await writeStoreMirror(dataSource.manager, [b.id])).toEqual({
            created: 3,
            updated: 3,
            deletedOrphans: [],
            catalogAssignmentsCopied: { products: 0, collections: 0 },
            basePriceLists: { created: 1, updated: 0 },
        });
        expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([]);
        expect(await dataSource.getRepository(Store).findOneByOrFail({ id: a.id })).toMatchObject({
            code: 'a2',
        });
        expect(await dataSource.getRepository(SalesChannel).findOneByOrFail({ id: b.id })).toMatchObject({
            token: 'a-token',
        });
    });

    /** A EUR list of the Store, saved without the mirror. */
    function storeList(storeId: ID, code: string, isBase: boolean) {
        return new PriceList({
            ownerStoreId: storeId,
            ownerSellerId: null,
            name: code,
            code,
            currencyCode: CurrencyCode.EUR,
            isBase,
            targets: [],
            markets: [],
        });
    }

    it('gives each Store a public base PriceList per currency of its Channel', async () => {
        const a = await saveChannel('a', {
            availableCurrencyCodes: [CurrencyCode.EUR, CurrencyCode.USD],
            pricesIncludeTax: false,
        });
        await writeStoreMirror(dataSource.manager);

        const lists = await dataSource
            .getRepository(PriceList)
            .find({ relations: { targets: true, markets: true }, order: { currencyCode: 'ASC' } });
        expect(lists.map(l => [l.code, l.currencyCode, l.ownerStoreId, l.ownerSellerId])).toEqual([
            ['base-eur', 'EUR', a.id, null],
            ['base-usd', 'USD', a.id, null],
        ]);
        for (const list of lists) {
            expect(list).toMatchObject({
                isBase: true,
                baseCurrencyCode: list.currencyCode,
                priority: 0,
                enabled: true,
                pricesIncludeTax: false,
                validFrom: null,
                validUntil: null,
                percentageAdjustment: null,
                markets: [],
            });
            expect(list.targets.map(t => [t.type, t.targetId])).toEqual([['public', '']]);
        }
    });

    it('adds the base list of a new currency, follows pricesIncludeTax, and keeps the old lists', async () => {
        const a = await saveChannel('a');
        await writeStoreMirror(dataSource.manager);
        await updateChannel(a.id, {
            defaultCurrencyCode: CurrencyCode.GBP,
            availableCurrencyCodes: [CurrencyCode.GBP],
            pricesIncludeTax: false,
        });

        // The base lists follow the Store's Markets, so the missing GBP list is drift once the
        // Market has the new currency
        expect((await findStoreMirrorDrift(dataSource.manager)).filter(d => d.entity !== 'Store')).toEqual([
            {
                entity: 'Market',
                id: a.id,
                code: 'a',
                kind: 'different',
                field: 'currencyCode',
                expected: 'GBP',
                found: 'EUR',
            },
            {
                entity: 'Market',
                id: a.id,
                code: 'a',
                kind: 'different',
                field: 'pricesIncludeTax',
                expected: false,
                found: true,
            },
        ]);
        expect((await writeStoreMirror(dataSource.manager, [a.id])).basePriceLists).toEqual({
            created: 1,
            updated: 0,
        });
        const lists = await dataSource.getRepository(PriceList).find({ order: { currencyCode: 'ASC' } });
        // No Market has EUR any more, so its list's pricesIncludeTax is left as it was.
        expect(lists.map(l => [l.currencyCode, l.pricesIncludeTax])).toEqual([
            ['EUR', true],
            ['GBP', false],
        ]);

        // The base list follows the Market, once the mirror has written the Channel's setting to it
        await updateChannel(a.id, { pricesIncludeTax: true });
        expect((await findStoreMirrorDrift(dataSource.manager)).filter(d => d.entity !== 'Store')).toEqual([
            {
                entity: 'Market',
                id: a.id,
                code: 'a',
                kind: 'different',
                field: 'pricesIncludeTax',
                expected: true,
                found: false,
            },
        ]);
        expect((await writeStoreMirror(dataSource.manager, [a.id])).basePriceLists).toEqual({
            created: 0,
            updated: 1,
        });
        expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([]);
    });

    it('gives a base list a free code when another list of the Store has its code', async () => {
        const a = await saveChannel('a');
        await writeStoreMirror(dataSource.manager);
        await dataSource.getRepository(PriceList).save(storeList(a.id, 'base-usd', false));
        await updateChannel(a.id, { availableCurrencyCodes: [CurrencyCode.EUR, CurrencyCode.USD] });

        await writeStoreMirror(dataSource.manager, [a.id]);
        const usd = await dataSource
            .getRepository(PriceList)
            .findOneByOrFail({ isBase: true, currencyCode: CurrencyCode.USD });
        expect(usd.code).toBe('base-usd-2');
    });

    it('allows one base list per owner and currency', async () => {
        const a = await saveChannel('a');
        await writeStoreMirror(dataSource.manager);
        const second = () => dataSource.getRepository(PriceList).save(storeList(a.id, 'another-base', true));
        await expect(second()).rejects.toThrow(/UNIQUE constraint failed/);
        // Lists which are not base lists don't collide.
        for (const code of ['sale-1', 'sale-2']) {
            await dataSource.getRepository(PriceList).save(storeList(a.id, code, false));
        }
        expect(await dataSource.getRepository(PriceList).count()).toBe(3);
    });

    describe('Markets with ids of their own', () => {
        function saveMarket(storeId: unknown, code: string) {
            return dataSource.getRepository(Market).save(
                new Market({
                    storeId: storeId as string,
                    code,
                    currencyCode: CurrencyCode.EUR,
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
            // A Channel update writes its own Market, not the one with its id
            await updateChannel(b.id, { pricesIncludeTax: false });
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
            await updateChannel(b.id, { token: 'b2-token' });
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
            await expect(writeStoresOfNewChannels(queryRunner, { warn })).rejects.toThrow(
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
            await expect(assertStoreMirrorWritten(queryRunner)).rejects.toThrow(
                `The table(s) ${storeTable} of the Store, Market, SalesChannel and CustomerPool`,
            );
        } finally {
            await queryRunner.release();
        }
    });

    describe('on startup', () => {
        const storesFindings = async () => {
            const queryRunner = dataSource.createQueryRunner();
            try {
                return checkV4DataMigrations(queryRunner, { checks: ['stores'] });
            } finally {
                await queryRunner.release();
            }
        };
        const writeNewChannels = async (warn: (message: string) => void) => {
            const queryRunner = dataSource.createQueryRunner();
            try {
                await writeStoresOfNewChannels(queryRunner, { warn });
            } finally {
                await queryRunner.release();
            }
        };

        it('refuses to start, and writes nothing, before the Stores of the Channels are written', async () => {
            await saveChannel('a');
            const warn = vi.fn();

            await writeNewChannels(warn);

            expect(await dataSource.getRepository(Store).count()).toBe(0);
            expect(warn).not.toHaveBeenCalled();
            expect(await storesFindings()).toEqual([
                {
                    check: 'stores',
                    severity: 'refusal',
                    message: expect.stringContaining('Call migrateChannelsToStores() from a migration'),
                },
            ]);
        });

        it('throws an error of a check which is not a refusal', async () => {
            await saveChannel('a');
            const queryRunner = dataSource.createQueryRunner();
            vi.spyOn(queryRunner, 'hasTable').mockRejectedValue(new TypeError('a bug in the check'));
            try {
                await expect(checkV4DataMigrations(queryRunner, { checks: ['stores'] })).rejects.toThrow(
                    TypeError,
                );
            } finally {
                await queryRunner.release();
            }
        });

        it('writes the Stores of the Channels which a v3 server created since', async () => {
            await saveChannel('a');
            await writeStoreMirror(dataSource.manager);
            const b = await saveChannel('b');
            expect(await storesFindings()).toEqual([
                {
                    check: 'stores',
                    severity: 'warning',
                    message: expect.stringContaining(`Channel(s) ${String(b.id)} have no Store`),
                },
            ]);
            const warn = vi.fn();

            await writeNewChannels(warn);

            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining(
                    `Wrote the Store, Market and SalesChannel of Channel(s) ${String(b.id)}`,
                ),
            );
            expect(await findStoreMirrorDrift(dataSource.manager)).toEqual([]);
            expect(await storesFindings()).toEqual([]);
        });
    });
});
