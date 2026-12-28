/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, OwnerKind, Permission } from '@vendure/common/lib/generated-types';
import { unique } from '@vendure/common/lib/unique';
import {
    applyPreset,
    Country,
    CustomerPool,
    dummyPaymentHandler,
    InitialData,
    isSeedError,
    listPresets,
    loadSeedPack,
    Market,
    MarketService,
    mergeConfig,
    PaymentMethod,
    PaymentMethodService,
    Populator,
    ProductService,
    RequestContext,
    RequestContextService,
    SEED_SENTINEL_KEYS,
    SeedPack,
    seedPack,
    seedRegions,
    SeedPackReference,
    SettingsStoreEntry,
    ShippingMethod,
    ShippingMethodService,
    StockLocation,
    Store,
    TaxCategory,
    TaxCategoryService,
    TaxRate,
    TransactionalConnection,
    User,
    VENDURE_VERSION,
    validateSeedAnswers,
    validateSeedPack,
    Zone,
    ZoneService,
} from '@vendure/core';
import { createStore, createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ISO_COUNTRIES } from '../src/data-import/base-data/iso-countries';

import { graphql } from './graphql/graphql-admin';
import {
    createAdministratorDocument,
    createProductDocument,
    createProductVariantsDocument,
    createRoleDocument,
    getSettingsStoreValueDocument,
    getTaxRatesListDocument,
    setSettingsStoreValueDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    getActiveOrderWithPriceDataDocument,
    setShippingAddressDocument,
} from './graphql/shop-definitions';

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

/** The code of the Store which Vendure creates on a new install. */
const DEFAULT_STORE_CODE = 'default-store';

describe('Base-data presets', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), { paymentOptions: { paymentMethodHandlers: [dummyPaymentHandler] } }),
    );

    // Restores the empty database that `server.init` cached, so each preset starts from nothing.
    async function resetToEmptyDatabase() {
        await server.destroy();
        await server.init(EMPTY_DATABASE);
    }

    function repo<T extends object>(entity: new (...args: any[]) => T) {
        return server.app.get(TransactionalConnection).rawConnection.getRepository(entity);
    }

    async function sentinelValue(key: string) {
        const entry = await repo(SettingsStoreEntry).findOne({ where: { key } });
        return entry?.value;
    }

    async function defaultMarket() {
        const store = await repo(Store).findOneOrFail({
            where: { code: DEFAULT_STORE_CODE },
            relations: {
                defaultMarket: { defaultTaxZone: true, defaultShippingZone: true },
            },
        });
        return store.defaultMarket!;
    }

    async function expectSeedError(promise: Promise<unknown>, code: string) {
        const error = await promise.then(
            () => undefined,
            e => e,
        );
        expect(isSeedError(error), `expected a SeedError, got ${String(error)}`).toBe(true);
        expect(error.vendureCode).toBe(code);
        return error;
    }

    async function superAdminContext() {
        const user = await repo(User).findOne({ where: { identifier: 'superadmin' } });
        return server.app.get(RequestContextService).create({
            apiType: 'admin',
            user: user!,
        });
    }

    /**
     * Creates a "Mug" product with one variant in each tax category, all at `price`, and returns
     * the variant IDs by tax category name.
     */
    async function addMug(price: number): Promise<Record<string, string>> {
        await adminClient.asSuperAdmin();
        const categories = await repo(TaxCategory).find();
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                translations: [{ languageCode: LanguageCode.en, name: 'Mug', slug: 'mug', description: '' }],
            },
        });
        const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
            input: categories.map(category => ({
                productId: createProduct.id,
                sku: `MUG-${category.name.toUpperCase()}`,
                price,
                taxCategoryId: String(category.id),
                translations: [{ languageCode: LanguageCode.en, name: `Mug ${category.name}` }],
                stockOnHand: 100,
            })),
        });
        return Object.fromEntries(
            categories.map(category => [
                category.name,
                createProductVariants.find(v => v?.sku === `MUG-${category.name.toUpperCase()}`)!.id,
            ]),
        );
    }

    beforeAll(async () => {
        await server.init(EMPTY_DATABASE);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('lists the presets', () => {
        expect(listPresets().map(p => p.name)).toEqual(['eu', 'uk', 'us', 'au', 'single-country']);
        expect(listPresets().find(p => p.name === 'single-country')!.options).toEqual({
            country: expect.objectContaining({ required: true }),
            currency: expect.objectContaining({ required: true }),
        });
    });

    describe('uk', () => {
        it(
            'creates the base data and records the sentinel',
            async () => {
                const result = await applyPreset(server.app, 'uk');

                expect(result.created).toEqual({
                    countries: ISO_COUNTRIES.length,
                    zones: 1,
                    taxCategories: 3,
                    taxRates: 3,
                    shippingMethods: 1,
                    paymentMethods: 1,
                    stockLocations: 0,
                });
                const market = await defaultMarket();
                expect(market.currencyCode).toBe('GBP');
                expect(market.availableLanguageCodes).toEqual([LanguageCode.en]);
                expect(market.pricesIncludeTax).toBe(true);
                expect(market.defaultTaxZone!.name).toBe('UK');
                expect(market.defaultShippingZone!.name).toBe('UK');

                const rates = await repo(TaxRate).find({ relations: { zone: true, category: true } });
                expect(rates.map(r => [r.category.name, r.value, r.zone?.name])).toEqual(
                    expect.arrayContaining([
                        ['Standard', 20, 'UK'],
                        ['Reduced', 5, 'UK'],
                        ['Zero', 0, 'UK'],
                    ]),
                );
                const categories = await repo(TaxCategory).find();
                expect(categories.find(c => c.isDefault)?.name).toBe('Standard');
                expect(await repo(ShippingMethod).count()).toBe(1);
                expect((await repo(PaymentMethod).find())[0].code).toBe('test-payment');
                expect(await repo(StockLocation).count()).toBe(1);
                expect(await repo(Country).count()).toBe(result.created.countries);

                expect(await sentinelValue(SEED_SENTINEL_KEYS.regions)).toEqual({
                    state: 'complete',
                    source: { type: 'core', version: VENDURE_VERSION },
                    regions: [{ preset: 'uk', options: {} }],
                    committedAt: expect.any(String),
                    completedAt: expect.any(String),
                });
            },
            TEST_SETUP_TIMEOUT_MS,
        );

        it('refuses a second preset, naming the applied one', async () => {
            const error = await expectSeedError(
                applyPreset(server.app, 'us'),
                'core.preset-database-not-empty',
            );
            expect(error.details.appliedPreset).toBe('uk');
            expect(error.fix[0].description).toContain('uk');
        });

        it(
            'the sentinel is read-only, and readable by the SuperAdmin only',
            async () => {
                await adminClient.asSuperAdmin();
                const { getSettingsStoreValue } = await adminClient.query(getSettingsStoreValueDocument, {
                    key: SEED_SENTINEL_KEYS.regions,
                });
                expect(getSettingsStoreValue).toEqual(
                    expect.objectContaining({ regions: [{ preset: 'uk', options: {} }] }),
                );
                const { setSettingsStoreValue } = await adminClient.query(setSettingsStoreValueDocument, {
                    input: { key: SEED_SENTINEL_KEYS.regions, value: { name: 'us' } },
                });
                expect(setSettingsStoreValue.result).toBe(false);
                expect(await sentinelValue(SEED_SENTINEL_KEYS.regions)).toEqual(
                    expect.objectContaining({ regions: [{ preset: 'uk', options: {} }] }),
                );

                const { createRole } = await adminClient.query(createRoleDocument, {
                    input: {
                        code: 'settings-reader',
                        description: 'Reads settings',
                        permissions: [Permission.ReadSettings, Permission.UpdateSettings],
                    },
                });
                await adminClient.query(createAdministratorDocument, {
                    input: {
                        firstName: 'Settings',
                        lastName: 'Reader',
                        emailAddress: 'settings-reader@test.com',
                        password: 'password',
                        roleAssignments: [{ roleId: createRole.id, scope: { kind: OwnerKind.GLOBAL } }],
                    },
                });
                await adminClient.asUserWithCredentials('settings-reader@test.com', 'password');
                const { getSettingsStoreValue: read } = await adminClient.query(
                    getSettingsStoreValueDocument,
                    { key: SEED_SENTINEL_KEYS.regions },
                );
                expect(read).toBeNull();
                await adminClient.asSuperAdmin();
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });

    describe('us', () => {
        beforeAll(resetToEmptyDatabase, TEST_SETUP_TIMEOUT_MS);

        it(
            'prices exclude tax and the only rate is 0',
            async () => {
                await applyPreset(server.app, 'us');
                const market = await defaultMarket();
                expect(market.currencyCode).toBe('USD');
                expect(market.pricesIncludeTax).toBe(false);
                const rates = await repo(TaxRate).find();
                expect(rates.map(r => r.value)).toEqual([0]);
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });

    describe('au', () => {
        beforeAll(resetToEmptyDatabase, TEST_SETUP_TIMEOUT_MS);

        it(
            'prices include GST at 10',
            async () => {
                await applyPreset(server.app, 'au');
                const market = await defaultMarket();
                expect(market.currencyCode).toBe('AUD');
                expect(market.pricesIncludeTax).toBe(true);
                expect(market.defaultTaxZone!.name).toBe('AU');
                const rates = await repo(TaxRate).find({ relations: { category: true } });
                expect(rates.map(r => [r.category.name, r.value])).toEqual(
                    expect.arrayContaining([
                        ['Standard', 10],
                        ['Zero', 0],
                    ]),
                );
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });

    describe('single-country', () => {
        beforeAll(resetToEmptyDatabase, TEST_SETUP_TIMEOUT_MS);

        it('requires the country and the currency', async () => {
            const error = await expectSeedError(
                applyPreset(server.app, 'single-country', { country: 'NZ' }),
                'core.preset-invalid-option',
            );
            expect(error.details).toEqual(
                expect.objectContaining({ option: 'currency', reason: 'is required' }),
            );
        });

        it('rejects an unknown country or currency, and an unknown option', async () => {
            await expectSeedError(
                applyPreset(server.app, 'single-country', { country: 'XX', currency: 'NZD' }),
                'core.preset-invalid-option',
            );
            await expectSeedError(
                applyPreset(server.app, 'single-country', { country: 'NZ', currency: 'XXX' }),
                'core.preset-invalid-option',
            );
            await expectSeedError(
                applyPreset(server.app, 'single-country', { country: 'NZ', currency: 'NZD', foo: 'x' }),
                'core.preset-invalid-option',
            );
        });

        it('rejects an unknown preset', async () => {
            await expectSeedError(applyPreset(server.app, 'mars'), 'core.preset-unknown');
        });

        it(
            'creates one zone and one standard rate at 0',
            async () => {
                await applyPreset(server.app, 'single-country', { country: 'NZ', currency: 'NZD' });
                const market = await defaultMarket();
                expect(market.currencyCode).toBe('NZD');
                const zones = await repo(Zone).find({ relations: { members: true } });
                expect(zones.map(z => [z.name, z.members.map(m => m.code)])).toEqual([['NZ', ['NZ']]]);
                const rates = await repo(TaxRate).find();
                expect(rates.map(r => [r.name, r.value])).toEqual([['Standard rate, set the value', 0]]);
                expect(await sentinelValue(SEED_SENTINEL_KEYS.regions)).toEqual(
                    expect.objectContaining({
                        regions: [{ preset: 'single-country', options: { country: 'NZ', currency: 'NZD' } }],
                    }),
                );
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });

    describe('eu', () => {
        beforeAll(resetToEmptyDatabase, TEST_SETUP_TIMEOUT_MS);

        it('requires the seller country to be a member state', async () => {
            for (const options of [{}, { country: 'GB' }] as Array<Record<string, string>>) {
                await expectSeedError(applyPreset(server.app, 'eu', options), 'core.preset-invalid-option');
            }
        });

        describe('applied', () => {
            it(
                'creates a standard and a reduced rate per member state, with the seller country as tax country',
                async () => {
                    const result = await applyPreset(server.app, 'eu', { country: 'DE' });
                    expect(result.created.taxRates).toBe(2 * 27);
                    expect(result.market.taxCountryCode).toBe('DE');
                    const market = await defaultMarket();
                    expect(market.currencyCode).toBe('EUR');
                    expect(market.pricesIncludeTax).toBe(true);
                    expect(market.taxCountryCode).toBe('DE');
                    const zone = await repo(Zone).findOne({
                        where: { name: 'EU' },
                        relations: { members: true },
                    });
                    expect(zone!.members.length).toBe(27);

                    await adminClient.asSuperAdmin();
                    const { taxRates } = await adminClient.query(getTaxRatesListDocument, {
                        options: { take: 100 },
                    });
                    // The DE country rates are the included rates, so the zone has none
                    expect(taxRates.items.filter(r => r.zone?.name === 'EU')).toEqual([]);
                    const de = taxRates.items.filter(r => r.region?.code === 'DE');
                    expect(de.map(r => [r.category.name, r.value]).sort()).toEqual([
                        ['Reduced', 7],
                        ['Standard', 19],
                    ]);
                },
                TEST_SETUP_TIMEOUT_MS,
            );

            it(
                'prices a DE and an FR order at the country rate',
                async () => {
                    const variantIds = await addMug(1190);
                    await shopClient.asAnonymousUser();
                    await shopClient.query(addItemToOrderDocument, {
                        productVariantId: variantIds.Standard,
                        quantity: 1,
                    });

                    async function lineFor(countryCode: string) {
                        await shopClient.query(setShippingAddressDocument, {
                            input: {
                                countryCode,
                                streetLine1: '1 Main St',
                                city: 'City',
                                postalCode: '12345',
                            },
                        });
                        const { activeOrder } = await shopClient.query(getActiveOrderWithPriceDataDocument);
                        return activeOrder!.lines[0];
                    }

                    const de = await lineFor('DE');
                    expect(de.taxRate).toBe(19);
                    expect(de.unitPriceWithTax).toBe(1190);

                    // The entered price includes the DE rate. FR takes out 19% and adds 20%.
                    const fr = await lineFor('FR');
                    expect(fr.taxRate).toBe(20);
                    expect(fr.unitPrice).toBe(1000);
                    expect(fr.unitPriceWithTax).toBe(1200);
                },
                TEST_SETUP_TIMEOUT_MS,
            );
        });
    });

    describe('presets and InitialData share one engine', () => {
        // The uk preset, in the terms of InitialData. InitialData has no default tax category, no
        // payment method description and no Market currency, so those are compared apart.
        const ukInitialData: InitialData = {
            defaultLanguage: LanguageCode.en,
            defaultZone: 'UK',
            countries: ISO_COUNTRIES.map(({ code, name }) => ({
                code,
                name,
                ...(code === 'GB' ? { zone: 'UK' } : {}),
            })),
            taxRates: [
                { name: 'Standard', percentage: 20 },
                { name: 'Reduced', percentage: 5 },
                { name: 'Zero', percentage: 0 },
            ],
            shippingMethods: [{ name: 'Flat rate', price: 500, taxRate: 20 }],
            paymentMethods: [
                {
                    name: 'Test payment',
                    handler: {
                        code: dummyPaymentHandler.code,
                        arguments: [{ name: 'automaticSettle', value: 'false' }],
                    },
                },
            ],
            collections: [],
        };

        async function baseDataRows() {
            const byId = { order: { id: 'ASC' as const } };
            const countries = await repo(Country).find({ ...byId, relations: { translations: true } });
            const zones = await repo(Zone).find({ ...byId, relations: { members: true } });
            const taxCategories = await repo(TaxCategory).find(byId);
            const taxRates = await repo(TaxRate).find({
                ...byId,
                relations: { category: true, zone: true, region: true },
            });
            const shippingMethods = await repo(ShippingMethod).find({
                ...byId,
                relations: { translations: true },
            });
            const paymentMethods = await repo(PaymentMethod).find({
                ...byId,
                relations: { translations: true },
            });
            const market = await defaultMarket();
            return {
                countries: countries.map(c => ({
                    id: c.id,
                    code: c.code,
                    enabled: c.enabled,
                    names: c.translations.map(t => [t.languageCode, t.name]),
                })),
                zones: zones.map(z => ({
                    id: z.id,
                    name: z.name,
                    members: z.members.map(m => m.code).sort(),
                })),
                taxCategories: taxCategories.map(c => ({ id: c.id, name: c.name, isDefault: c.isDefault })),
                taxRates: taxRates.map(r => ({
                    id: r.id,
                    name: r.name,
                    value: r.value,
                    enabled: r.enabled,
                    category: r.category.name,
                    zone: r.zone?.name,
                    region: r.region?.code,
                })),
                shippingMethods: shippingMethods.map(m => ({
                    id: m.id,
                    code: m.code,
                    fulfillmentHandlerCode: m.fulfillmentHandlerCode,
                    checker: m.checker,
                    calculator: m.calculator,
                    translations: m.translations.map(t => [t.languageCode, t.name, t.description]),
                })),
                paymentMethods: paymentMethods.map(m => ({
                    id: m.id,
                    code: m.code,
                    enabled: m.enabled,
                    handler: m.handler,
                    translations: m.translations.map(t => [t.languageCode, t.name, t.description]),
                })),
                market: {
                    currencyCode: market.currencyCode,
                    pricesIncludeTax: market.pricesIncludeTax,
                    defaultTaxZone: market.defaultTaxZone?.name,
                    defaultShippingZone: market.defaultShippingZone?.name,
                },
            };
        }

        it(
            'creates the same rows from the uk preset and from the same data as InitialData',
            async () => {
                await resetToEmptyDatabase();
                await applyPreset(server.app, 'uk');
                const fromPreset = await baseDataRows();

                await resetToEmptyDatabase();
                await server.app.get(Populator).populateInitialData(ukInitialData);
                const fromInitialData = await baseDataRows();

                // What only a preset can express
                expect(fromPreset.taxCategories.filter(c => c.isDefault).map(c => c.name)).toEqual([
                    'Standard',
                ]);
                expect(fromInitialData.taxCategories.filter(c => c.isDefault)).toEqual([]);
                expect(fromPreset.paymentMethods[0].translations).toEqual([
                    [
                        LanguageCode.en,
                        'Test payment',
                        'Takes no real payment. Created only outside production.',
                    ],
                ]);
                expect(fromPreset.market).toEqual({
                    currencyCode: 'GBP',
                    pricesIncludeTax: true,
                    defaultTaxZone: 'UK',
                    defaultShippingZone: 'UK',
                });
                expect(fromInitialData.market).toEqual({
                    ...fromPreset.market,
                    currencyCode: 'USD',
                    pricesIncludeTax: false,
                });

                // Everything else is the same, ids included
                const common = (rows: Awaited<ReturnType<typeof baseDataRows>>) => ({
                    ...rows,
                    taxCategories: rows.taxCategories.map(({ isDefault, ...c }) => c),
                    paymentMethods: rows.paymentMethods.map(({ translations, ...m }) => ({
                        ...m,
                        names: translations.map(([languageCode, name]) => [languageCode, name]),
                    })),
                    market: undefined,
                });
                expect(fromInitialData.countries.length).toBe(ISO_COUNTRIES.length);
                expect(common(fromInitialData)).toEqual(common(fromPreset));
            },
            TEST_SETUP_TIMEOUT_MS,
        );

        it(
            'sets the default zone on every Market of the Store, and the currency on the default one',
            async () => {
                await resetToEmptyDatabase();
                const ctx = await superAdminContext();
                const second = await server.app.get(MarketService).create(ctx, {
                    code: 'second',
                    currencyCode: CurrencyCode.EUR,
                    defaultLanguageCode: LanguageCode.en,
                    pricesIncludeTax: false,
                });

                await applyPreset(server.app, 'uk');

                const market = await repo(Market).findOneOrFail({
                    where: { id: second.id },
                    relations: { defaultTaxZone: true, defaultShippingZone: true },
                });
                expect(market.defaultTaxZone?.name).toBe('UK');
                expect(market.defaultShippingZone?.name).toBe('UK');
                expect(market.currencyCode).toBe(CurrencyCode.EUR);
                expect((await defaultMarket()).currencyCode).toBe(CurrencyCode.GBP);
            },
            TEST_SETUP_TIMEOUT_MS,
        );

        it(
            'puts InitialData tax rates only on the zones that apply in the Store',
            async () => {
                await resetToEmptyDatabase();
                const ctx = await superAdminContext();
                const zoneService = server.app.get(ZoneService);
                await zoneService.create(ctx, { name: 'Global' });
                await adminClient.asSuperAdmin();
                await createStore(adminClient, {
                    code: 'other-store',
                    token: 'other-store',
                    currencyCode: CurrencyCode.EUR,
                    defaultLanguageCode: LanguageCode.en,
                    pricesIncludeTax: true,
                });
                await zoneService.create(ctx, {
                    name: 'Other store zone',
                    owner: {
                        kind: OwnerKind.STORE,
                        storeId: (await repo(Store).findOneByOrFail({ code: 'other-store' })).id,
                    },
                });

                // Without a Store, the context of a database with several Stores sees the global zones
                await server.app.get(Populator).populateInitialData(ukInitialData);

                const rates = await repo(TaxRate).find({ relations: { zone: true } });
                expect(unique(rates.map(r => r.zone?.name)).sort()).toEqual(['Global', 'UK']);
            },
            TEST_SETUP_TIMEOUT_MS,
        );

        it(
            'goes on after a failed InitialData step',
            async () => {
                await resetToEmptyDatabase();
                const spy = vi
                    .spyOn(server.app.get(ShippingMethodService), 'create')
                    .mockRejectedValueOnce(new Error('forced failure'));
                await server.app.get(Populator).populateInitialData(ukInitialData);
                spy.mockRestore();

                expect(await repo(ShippingMethod).count()).toBe(0);
                expect(await repo(PaymentMethod).count()).toBe(1);
                expect((await defaultMarket()).defaultTaxZone?.name).toBe('UK');
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });

    describe('refusals', () => {
        const createdBefore: Array<[string, (ctx: RequestContext) => Promise<unknown>]> = [
            [
                'products',
                ctx =>
                    server.app.get(ProductService).create(ctx, {
                        translations: [
                            { languageCode: LanguageCode.en, name: 'P', slug: 'p', description: '' },
                        ],
                    }),
            ],
            ['taxCategories', ctx => server.app.get(TaxCategoryService).create(ctx, { name: 'Existing' })],
            [
                'shippingMethods',
                ctx =>
                    server.app.get(ShippingMethodService).create(ctx, {
                        code: 'existing',
                        fulfillmentHandler: 'manual-fulfillment',
                        checker: { code: 'default-shipping-eligibility-checker', arguments: [] },
                        calculator: { code: 'default-shipping-calculator', arguments: [] },
                        translations: [{ languageCode: LanguageCode.en, name: 'Existing', description: '' }],
                    }),
            ],
            ['zones', ctx => server.app.get(ZoneService).create(ctx, { name: 'Existing' })],
            [
                'stores',
                async () => {
                    // Written directly: StoreService.create() needs the Zones, which this case has none of
                    const pool = await repo(CustomerPool).findOneOrFail({ where: {} });
                    await repo(Store).save(
                        new Store({ code: 'second', poolId: pool.id, defaultLanguageCode: LanguageCode.en }),
                    );
                },
            ],
        ];

        it.each(createdBefore)(
            'refuses a database that has %s, and writes nothing',
            async (field, create) => {
                await resetToEmptyDatabase();
                await create(await superAdminContext());

                const error = await expectSeedError(
                    applyPreset(server.app, 'uk'),
                    'core.preset-database-not-empty',
                );
                const counts = { ...error.details };
                delete counts.appliedPreset;
                expect(counts).toEqual({
                    countries: 0,
                    zones: 0,
                    taxRates: 0,
                    taxCategories: 0,
                    shippingMethods: 0,
                    products: 0,
                    orders: 0,
                    customers: 0,
                    stores: field === 'stores' ? 2 : 1,
                    ...(field === 'stores' ? {} : { [field]: 1 }),
                });
                expect(await repo(Country).count()).toBe(0);
                expect(await sentinelValue(SEED_SENTINEL_KEYS.regions)).toBeUndefined();
            },
            TEST_SETUP_TIMEOUT_MS,
        );

        it(
            'creates no test payment method when one has its code',
            async () => {
                await resetToEmptyDatabase();
                await server.app.get(PaymentMethodService).create(await superAdminContext(), {
                    code: 'test-payment',
                    enabled: true,
                    handler: {
                        code: dummyPaymentHandler.code,
                        arguments: [{ name: 'automaticSettle', value: 'false' }],
                    },
                    translations: [{ languageCode: LanguageCode.en, name: 'Plugin', description: '' }],
                });

                const result = await applyPreset(server.app, 'uk');

                expect(result.created.paymentMethods).toBe(0);
                expect(result.notices).toEqual([
                    'No test payment method was created, because a payment method with the code "test-payment" exists.',
                ]);
                expect(await repo(PaymentMethod).count()).toBe(1);
            },
            TEST_SETUP_TIMEOUT_MS,
        );

        // A payment plugin can create its method when it starts, before any preset runs.
        it(
            'applies on a database that has a payment method',
            async () => {
                await resetToEmptyDatabase();
                await server.app.get(PaymentMethodService).create(await superAdminContext(), {
                    code: 'existing',
                    enabled: true,
                    handler: {
                        code: dummyPaymentHandler.code,
                        arguments: [{ name: 'automaticSettle', value: 'false' }],
                    },
                    translations: [{ languageCode: LanguageCode.en, name: 'Existing', description: '' }],
                });

                const result = await applyPreset(server.app, 'uk');

                expect(result.created.paymentMethods).toBe(1);
                expect(await repo(PaymentMethod).count()).toBe(2);
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });

    // A store seeded by any preset passes the store check once it sells a product in each of its
    // tax categories. The tax-inclusive presets put a zone rate on the default tax zone, so the check
    // knows the rate entered prices include. The only finding left is the warning about the test
    // SuperAdmin password.
    describe('store readiness', () => {
        const storeReadinessDocument = graphql(`
            query StoreReadiness {
                storeReadiness {
                    ready
                    findings {
                        code
                        severity
                    }
                }
            }
        `);

        it.each<[string, Record<string, string>]>([
            ['uk', {}],
            ['au', {}],
            ['us', {}],
            ['single-country', { country: 'NZ', currency: 'NZD' }],
            ['eu', { country: 'DE' }],
        ])(
            'a store seeded with the %s preset is ready',
            async (preset, options) => {
                await resetToEmptyDatabase();
                await applyPreset(server.app, preset, options);
                await addMug(1000);

                const { storeReadiness } = await adminClient.query(storeReadinessDocument);

                expect(storeReadiness.findings).toEqual([
                    { code: 'store.auth.default-superadmin-password', severity: 'WARNING' },
                ]);
                expect(storeReadiness.ready).toBe(true);
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });

    describe('a failure rolls back the data and the sentinel', () => {
        beforeAll(resetToEmptyDatabase, TEST_SETUP_TIMEOUT_MS);

        it(
            'leaves neither data nor sentinel, and the preset can then run',
            async () => {
                const spy = vi
                    .spyOn(server.app.get(ShippingMethodService), 'create')
                    .mockRejectedValueOnce(new Error('forced failure'));
                await expect(applyPreset(server.app, 'uk')).rejects.toThrow('forced failure');
                spy.mockRestore();

                expect(await repo(Country).count()).toBe(0);
                expect(await repo(Zone).count()).toBe(0);
                expect(await repo(TaxRate).count()).toBe(0);
                expect(await sentinelValue(SEED_SENTINEL_KEYS.regions)).toBeUndefined();

                await applyPreset(server.app, 'uk');
                expect(await sentinelValue(SEED_SENTINEL_KEYS.regions)).toEqual(
                    expect.objectContaining({ regions: [{ preset: 'uk', options: {} }] }),
                );
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });

    describe('in production', () => {
        beforeAll(resetToEmptyDatabase, TEST_SETUP_TIMEOUT_MS);

        it(
            'creates no test payment method',
            async () => {
                const originalNodeEnv = process.env.NODE_ENV;
                process.env.NODE_ENV = 'production';
                try {
                    const result = await applyPreset(server.app, 'uk');
                    expect(result.created.paymentMethods).toBe(0);
                    expect(result.notices).toEqual([
                        'No test payment method was created, because NODE_ENV is production.',
                    ]);
                } finally {
                    process.env.NODE_ENV = originalNodeEnv;
                }
                expect(await repo(PaymentMethod).count()).toBe(0);
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });

    describe('seed packs', () => {
        const reference: SeedPackReference = {
            name: 'fixture',
            source: { type: 'package', package: './fixture-pack', version: '1.0.0' },
            answers: { zones: ['A', 'B'] },
        };
        const afterCommit = vi.fn<NonNullable<SeedPack['afterCommit']>>(() => Promise.resolve());

        function createPack(overrides: Partial<SeedPack<any>> = {}): SeedPack<{ zones: string[] }> {
            return {
                name: 'fixture',
                answers: {
                    zones: { type: 'string-list', description: 'Zones to create', required: true },
                    size: {
                        type: 'string',
                        description: 'A size',
                        default: 'small',
                        choices: ['small', 'big'],
                    },
                },
                async seed(ctx, app, { answers }) {
                    for (const name of answers.zones) {
                        await app.get(ZoneService).create(ctx, { name });
                    }
                    return { zones: answers.zones.length };
                },
                ...overrides,
            };
        }

        const countZones = (name: string) => repo(Zone).count({ where: { name } });

        describe('without a database', () => {
            it('validates the shape of a pack', () => {
                expect(() => validateSeedPack({ seed: () => undefined }, 'pkg')).toThrow('without a name');
                expect(() => validateSeedPack({ name: 'x' }, 'pkg')).toThrow('without a seed function');
                expect(() =>
                    validateSeedPack({ name: 'x', seed: () => undefined, afterCommit: 1 }, 'pkg'),
                ).toThrow('afterCommit that is not a function');
                expect(validateSeedPack(createPack(), 'pkg').name).toBe('fixture');
            });

            it('blames the pack for an answer definition that is not valid', () => {
                const withAnswer = (definition: unknown) => () =>
                    validateSeedPack({ ...createPack(), answers: { count: definition } }, 'pkg');
                expect(withAnswer({ type: 'integer' })).toThrow('an answer "count" whose type is not one of');
                expect(withAnswer({ type: 'string', choices: 'a' })).toThrow('choices are not a list');
            });

            it('fills in the defaults of the answers', () => {
                expect(validateSeedAnswers(createPack(), { zones: ['A'] })).toEqual({
                    zones: ['A'],
                    size: 'small',
                });
            });

            it.each([
                ['zones', {}, 'is required'],
                ['zones', { zones: 'A' }, 'must be a list of strings'],
                ['size', { zones: [], size: 3 }, 'must be a string'],
                ['size', { zones: [], size: 'medium' }, 'must be one of small, big'],
                ['color', { zones: [], color: 'red' }, 'is not known; the answers are zones, size'],
            ])('refuses the answer %s of %o', async (answer, answers, reason) => {
                const error = await expectSeedError(
                    Promise.resolve().then(() => validateSeedAnswers(createPack(), answers as any)),
                    'core.seed-answer-invalid',
                );
                expect(error.details).toEqual({ pack: 'fixture', answer, reason });
            });

            it('refuses an answer the pack itself refuses', () => {
                const pack = createPack({ validate: () => ({ answer: 'zones', reason: 'is too long' }) });
                expect(() => validateSeedAnswers(pack, { zones: ['A'] })).toThrow('"zones" answer');
            });

            it('loads the pack a reference names from a package', () => {
                const dir = path.join(__dirname, 'fixtures/seed-pack');
                expect(loadSeedPack(reference, dir).name).toBe('fixture');
                expect(() => loadSeedPack({ ...reference, name: 'absent' }, dir)).toThrow(
                    'has no seed pack "absent"',
                );
            });
        });

        describe('on a database', () => {
            beforeAll(resetToEmptyDatabase, TEST_SETUP_TIMEOUT_MS);

            it('refuses a pack whose name differs from the reference', async () => {
                await expectSeedError(
                    seedPack(server.app, 'structure', reference, createPack({ name: 'other' })),
                    'core.seed-pack-invalid',
                );
            });

            it(
                'a failed seed leaves no data and no sentinel',
                async () => {
                    const failing = createPack({
                        seed: async (ctx, app) => {
                            await app.get(ZoneService).create(ctx, { name: 'A' });
                            throw new Error('seed failed');
                        },
                        afterCommit,
                    });
                    await expect(seedPack(server.app, 'structure', reference, failing)).rejects.toThrow(
                        'seed failed',
                    );
                    expect(await countZones('A')).toBe(0);
                    // Nor the shared base data that comes before the structure
                    expect(await repo(Country).count()).toBe(0);
                    expect(await sentinelValue(SEED_SENTINEL_KEYS.structure)).toBeUndefined();
                    expect(afterCommit).not.toHaveBeenCalled();
                },
                TEST_SETUP_TIMEOUT_MS,
            );

            it('a failure after the commit is repeated by the next call, without seeding again', async () => {
                const pack = createPack({ afterCommit });
                afterCommit.mockRejectedValueOnce(new Error('no images'));
                const error = await expectSeedError(
                    seedPack(server.app, 'structure', reference, pack),
                    'core.seed-after-commit-failed',
                );
                expect(error.message).toContain('no images');
                expect(await countZones('A')).toBe(1);
                expect(await repo(Country).count()).toBe(ISO_COUNTRIES.length);
                expect(await sentinelValue(SEED_SENTINEL_KEYS.structure)).toEqual({
                    ...reference,
                    state: 'committed',
                    committedAt: expect.any(String),
                });

                // The later parts wait until the earlier one is complete.
                await expectSeedError(
                    seedRegions(server.app, [{ preset: 'uk', options: {} }]),
                    'core.seed-part-unfinished',
                );
                await expectSeedError(
                    seedPack(server.app, 'sampleData', reference, pack),
                    'core.seed-part-unfinished',
                );
                // Another pack cannot finish it.
                await expectSeedError(
                    seedPack(
                        server.app,
                        'structure',
                        { ...reference, name: 'other' },
                        createPack({ name: 'other' }),
                    ),
                    'core.seed-already-seeded',
                );

                afterCommit.mockClear();
                const changed = { ...reference, answers: { zones: ['C'] } };
                expect(await seedPack(server.app, 'structure', changed, pack)).toEqual({
                    status: 'finished',
                    result: undefined,
                    notices: [],
                });
                expect(await countZones('A')).toBe(1);
                expect(await countZones('C')).toBe(0);
                expect(afterCommit).toHaveBeenCalledTimes(1);
                // With the answers that were seeded, not the ones of this call.
                expect(afterCommit.mock.calls[0][2]).toEqual({
                    part: 'structure',
                    answers: { zones: ['A', 'B'], size: 'small' },
                    earlier: {},
                });
                expect(await sentinelValue(SEED_SENTINEL_KEYS.structure)).toEqual({
                    ...reference,
                    state: 'complete',
                    committedAt: expect.any(String),
                    completedAt: expect.any(String),
                });
                await expectSeedError(
                    seedPack(server.app, 'structure', reference, pack),
                    'core.seed-already-seeded',
                );
            });

            it('seeds the sample data into the shop, and gives the pack the earlier parts', async () => {
                await seedRegions(server.app, [{ preset: 'uk', options: {} }]);
                const seed = vi.fn(() => Promise.resolve({ products: 0 }));
                expect(await seedPack(server.app, 'sampleData', reference, createPack({ seed }))).toEqual({
                    status: 'seeded',
                    result: { products: 0 },
                    notices: [],
                });
                expect(seed).toHaveBeenCalledWith(
                    expect.anything(),
                    expect.anything(),
                    expect.objectContaining({
                        earlier: {
                            regions: expect.objectContaining({ state: 'complete' }),
                            structure: expect.objectContaining({ name: 'fixture', state: 'complete' }),
                        },
                    }),
                );
            });

            it('refuses sample data in a shop with a product, and without a sentinel in any set up database', async () => {
                const entries = repo(SettingsStoreEntry);
                await entries.delete({ key: SEED_SENTINEL_KEYS.sampleData });
                await addMug(100);
                const error = await expectSeedError(
                    seedPack(server.app, 'sampleData', reference, createPack()),
                    'core.seed-shop-not-empty',
                );
                expect(error.details.reason).toBe('1 product');

                await entries.delete({ key: SEED_SENTINEL_KEYS.structure });
                await entries.delete({ key: SEED_SENTINEL_KEYS.regions });
                const unknown = await expectSeedError(
                    seedPack(server.app, 'structure', reference, createPack()),
                    'core.seed-shop-not-empty',
                );
                expect(unknown.details.reason).toContain('zones');
            });
        });
    });
});
