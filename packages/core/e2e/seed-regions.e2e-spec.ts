import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    Country,
    CreateRecordRegion,
    dummyPaymentHandler,
    isSeedError,
    Market,
    MarketService,
    mergeConfig,
    PaymentMethod,
    SEED_SENTINEL_KEYS,
    seedPack,
    SeedPack,
    seedRegions,
    SettingsStoreEntry,
    Store,
    StoreService,
    TransactionalConnection,
    Zone,
    ZoneService,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createProductDocument, createProductVariantsDocument } from './graphql/shared-definitions';

const EMPTY_DATABASE = {
    initialData: {
        defaultLanguage: LanguageCode.en,
        defaultZone: 'none',
        countries: [],
        taxRates: [],
        paymentMethods: [],
        shippingMethods: [],
        collections: [],
    },
    customerCount: 0,
};

const DEFAULT_MARKET_CODE = 'default-store';
const EU: CreateRecordRegion = { preset: 'eu', options: { country: 'DE' }, countries: ['DE', 'FR'] };
const UK: CreateRecordRegion = { marketCode: 'uk', preset: 'uk', options: {} };

/** A structure pack whose `seed` is given. */
function structure(seed: SeedPack['seed']) {
    const reference = {
        name: 'shop',
        source: { type: 'package' as const, package: 'shop-pack', version: '1.0.0' },
        answers: {},
    };
    return [reference, { name: 'shop', seed }] as const;
}

const ukMarketPack = structure(async (ctx, app) => {
    await app.get(MarketService).create(ctx, {
        code: 'uk',
        currencyCode: CurrencyCode.USD,
        defaultLanguageCode: LanguageCode.en,
        pricesIncludeTax: false,
    });
});

// A Store is created with a zone. The region replaces it.
const secondStorePack = structure(async (ctx, app) => {
    const { id } = await app.get(ZoneService).create(ctx, { name: 'Placeholder' });
    await app.get(StoreService).create(ctx, {
        code: 'uk',
        token: 'uk-token',
        currencyCode: CurrencyCode.USD,
        defaultLanguageCode: LanguageCode.en,
        pricesIncludeTax: false,
        defaultTaxZoneId: id,
        defaultShippingZoneId: id,
    });
});

describe('seedRegions()', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [dummyPaymentHandler] },
        }),
    );
    let isRunning = false;

    beforeEach(async () => {
        if (isRunning) {
            await server.destroy();
        }
        await server.init(EMPTY_DATABASE);
        isRunning = true;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    function repo<T extends object>(entity: new (...args: any[]) => T) {
        return server.app.get(TransactionalConnection).rawConnection.getRepository(entity);
    }

    function findMarkets() {
        return repo(Market).find({
            relations: { countries: true, defaultTaxZone: true, store: true },
            order: { id: 'ASC' },
        });
    }

    async function expectInvalid(regions: CreateRecordRegion[], reason: string) {
        const error = await seedRegions(server.app, regions).then(
            () => undefined,
            e => e,
        );
        expect(isSeedError(error) && error.vendureCode, String(error)).toBe('core.seed-regions-invalid');
        expect(error.details.reason).toContain(reason);
        expect(await repo(Zone).count()).toBe(0);
        expect(await repo(SettingsStoreEntry).count({ where: { key: SEED_SENTINEL_KEYS.regions } })).toBe(0);
    }

    it('names the first Market after the country of a single-country region', async () => {
        const result = await seedRegions(server.app, [
            { preset: 'single-country', options: { country: 'CH', currency: 'CHF' } },
        ]);

        expect(result.regions.map(r => r.marketCode)).toEqual(['ch']);
        expect((await findMarkets()).map(m => m.code)).toEqual(['ch']);
    });

    it('keeps the code of the first Market when another region has the code it would get', async () => {
        await seedRegions(server.app, [EU, { ...UK, marketCode: 'eu' }]);

        expect((await findMarkets()).map(m => m.code)).toEqual([DEFAULT_MARKET_CODE, 'eu']);
    });

    it('sets up a Market for each region, and records all of them', async () => {
        const result = await seedRegions(server.app, [EU, UK]);

        expect(result.created).toMatchObject({ zones: 2, paymentMethods: 1, shippingMethods: 1 });
        expect(result.created.countries).toBe(await repo(Country).count());
        expect(result.regions.map(r => r.marketCode)).toEqual(['eu', 'uk']);
        const [eu, uk] = await findMarkets();
        expect(eu).toMatchObject({ code: 'eu', currencyCode: 'EUR', taxCountryCode: 'DE' });
        expect(eu.countries.map(c => c.code).sort((a, b) => a.localeCompare(b))).toEqual(['DE', 'FR']);
        expect(uk).toMatchObject({ code: 'uk', currencyCode: 'GBP', taxCountryCode: 'GB' });
        expect(uk.countries.map(c => c.code)).toEqual(['GB']);

        const entry = await repo(SettingsStoreEntry).findOneByOrFail({ key: SEED_SENTINEL_KEYS.regions });
        expect(entry.value).toMatchObject({ state: 'complete', regions: [EU, UK] });

        await expect(seedRegions(server.app, [EU])).rejects.toMatchObject({
            vendureCode: 'core.seed-already-seeded',
            details: { name: 'eu, uk' },
        });

        await adminClient.asSuperAdmin();
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                translations: [{ languageCode: LanguageCode.en, name: 'Mug', slug: 'mug', description: '' }],
            },
        });
        const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId: createProduct.id,
                    sku: 'MUG',
                    price: 1000,
                    translations: [{ languageCode: LanguageCode.en, name: 'Mug' }],
                },
            ],
        });
        expect(createProductVariants).toHaveLength(1);
    });

    it('writes nothing when a later region is wrong', async () => {
        await expect(seedRegions(server.app, [EU, { ...UK, countries: ['DE'] }])).rejects.toMatchObject({
            vendureCode: 'core.preset-invalid-option',
        });

        expect(await repo(Country).count()).toBe(0);
        expect(await repo(Zone).count()).toBe(0);
        expect((await findMarkets()).map(m => m.code)).toEqual([DEFAULT_MARKET_CODE]);
    });

    it('needs a region for the default Market, and one region for each Market', async () => {
        await expectInvalid([], 'there is no region');
        await expectInvalid([UK], `no region sets up the default Market "${DEFAULT_MARKET_CODE}"`);
        await expectInvalid(
            [EU, { ...UK, marketCode: DEFAULT_MARKET_CODE }],
            `two regions set up the Market "${DEFAULT_MARKET_CODE}"`,
        );
    });

    it('keeps the code of the first Market when the structure created a Market with the new code', async () => {
        await seedPack(server.app, 'structure', ...ukMarketPack);

        await seedRegions(server.app, [{ preset: 'uk', options: {} }]);

        expect((await findMarkets()).map(m => m.code)).toEqual([DEFAULT_MARKET_CODE, 'uk']);
    });

    it('sets up the Market that the structure created', async () => {
        await seedPack(server.app, 'structure', ...ukMarketPack);

        const [, created] = await findMarkets();
        const result = await seedRegions(server.app, [EU, UK]);

        // The structure seeded the shared base data
        expect(result.created).toMatchObject({ countries: 0, paymentMethods: 0, zones: 2 });
        expect(result.notices.join()).not.toContain('payment');
        const markets = await findMarkets();
        expect(markets).toHaveLength(2);
        expect(markets[1]).toMatchObject({
            code: 'uk',
            currencyCode: 'GBP',
            id: created.id,
            taxCountryCode: 'GB',
        });
    });

    it('sets up the default Market of a Store that the structure created', async () => {
        await seedPack(server.app, 'structure', ...secondStorePack);
        expect(await repo(Store).count()).toBe(2);

        const result = await seedRegions(server.app, [EU, UK]);

        expect(result.created).toMatchObject({ zones: 2, shippingMethods: 2 });
        const markets = await findMarkets();
        expect(markets.map(m => [m.store.code, m.code, m.currencyCode])).toEqual([
            ['default-store', 'eu', 'EUR'],
            ['uk', 'uk', 'GBP'],
        ]);
        expect(markets.map(m => m.defaultTaxZone?.name)).toEqual(['EU', 'UK']);
        expect(await repo(PaymentMethod).count()).toBe(1);
    });
});
