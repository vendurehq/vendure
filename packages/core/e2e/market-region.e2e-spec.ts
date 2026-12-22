/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    applyPreset,
    Country,
    defaultShippingCalculator,
    dummyPaymentHandler,
    isSeedError,
    Market,
    MarketRegionInput,
    MarketService,
    mergeConfig,
    Order,
    PaymentMethod,
    RequestContextService,
    seedMarketRegion,
    seedSharedBaseData,
    ShippingCalculator,
    ShippingMethod,
    ShippingMethodService,
    Store,
    TaxCategory,
    TaxCategoryService,
    TaxRate,
    TaxRateService,
    TransactionalConnection,
    User,
    Zone,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ISO_COUNTRIES } from '../src/data-import/base-data/iso-countries';

import { graphql } from './graphql/graphql-admin';
import { createProductDocument, createProductVariantsDocument } from './graphql/shared-definitions';
import {
    addItemDocument,
    addPaymentDocument,
    getActiveOrderWithPriceDataDocument,
    getEligibleShippingMethodsDocument,
    setCustomerResultDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
    transitionToStateDocument,
} from './graphql/shop-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';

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

/** Without a marketCode, it sets up the default Market of the Store. */
const EU: MarketRegionInput = {
    preset: 'eu',
    options: { country: 'DE' },
    countries: ['DE', 'FR'],
};
const DEFAULT_MARKET_CODE = 'default-store';
const UK: MarketRegionInput = { marketCode: 'uk', preset: 'uk' };

const ownCalculator = new ShippingCalculator({
    code: 'own-calculator',
    description: [{ languageCode: LanguageCode.en, value: 'Own calculator' }],
    args: {},
    calculate: () => ({ price: 100, priceIncludesTax: true, taxRate: 0 }),
});

const storeReadinessDocument = graphql(`
    query MarketRegionStoreReadiness {
        storeReadiness {
            findings {
                code
            }
        }
    }
`);

describe('A preset for each Market', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            paymentOptions: { paymentMethodHandlers: [dummyPaymentHandler] },
            shippingOptions: { shippingCalculators: [defaultShippingCalculator, ownCalculator] },
        }),
    );

    beforeAll(async () => {
        await server.init(EMPTY_DATABASE);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function resetToEmptyDatabase() {
        await server.destroy();
        await server.init(EMPTY_DATABASE);
    }

    function repo<T extends object>(entity: new (...args: any[]) => T) {
        return server.app.get(TransactionalConnection).rawConnection.getRepository(entity);
    }

    async function superAdminContext() {
        const user = await repo(User).findOneOrFail({ where: { identifier: 'superadmin' } });
        return server.app.get(RequestContextService).create({ apiType: 'admin', user });
    }

    async function seedRegions(...regions: MarketRegionInput[]) {
        const ctx = await superAdminContext();
        await seedSharedBaseData(ctx, server.app);
        const results = [];
        for (const region of regions) {
            results.push(await seedMarketRegion(ctx, server.app, region));
        }
        return results;
    }

    async function marketByCode(code: string) {
        return repo(Market).findOneOrFail({
            where: { code },
            relations: { defaultTaxZone: true, defaultShippingZone: true, countries: true },
        });
    }

    /** The rates as `category target value`, sorted, for the given zones and countries. */
    async function rateTable(targets: string[]) {
        const rates = await repo(TaxRate).find({ relations: { category: true, zone: true, region: true } });
        return rates
            .map(r => ({ target: r.region?.code ?? r.zone!.name, category: r.category.name, value: r.value }))
            .filter(r => targets.includes(r.target))
            .map(r => `${r.category} ${r.target} ${r.value}`)
            .sort();
    }

    async function calculatorArgs() {
        const methods = await repo(ShippingMethod).find();
        expect(methods.map(m => m.code)).toEqual(['flat-rate']);
        return Object.fromEntries(methods[0].calculator.args.map(arg => [arg.name, arg.value]));
    }

    /** Creates a product with one variant in the standard tax category, and returns the variant's id. */
    async function createVariant(prices: Array<{ currencyCode: CurrencyCode; price: number }>) {
        await adminClient.asSuperAdmin();
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                translations: [{ languageCode: LanguageCode.en, name: 'Mug', slug: 'mug', description: '' }],
            },
        });
        const standard = await repo(TaxCategory).findOneOrFail({ where: { name: 'Standard' } });
        const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
            input: [
                {
                    productId: createProduct.id,
                    sku: 'MUG',
                    prices,
                    taxCategoryId: `T_${standard.id}`,
                    translations: [{ languageCode: LanguageCode.en, name: 'Mug' }],
                    stockOnHand: 100,
                },
            ],
        });
        return createProductVariants[0]!.id;
    }

    async function startOrder(marketCode: string, productVariantId: string) {
        shopClient.setMarketCode(marketCode);
        await shopClient.asAnonymousUser();
        const { addItemToOrder } = await shopClient.query(addItemDocument, { productVariantId, quantity: 1 });
        expect(addItemToOrder).toHaveProperty('lines');
        await shopClient.query(setCustomerResultDocument, {
            input: { emailAddress: 'guest@test.com', firstName: 'Test', lastName: 'Guest' },
        });
    }

    function shipTo(countryCode: string) {
        return shopClient.query(setShippingAddressDocument, {
            input: { countryCode, streetLine1: '1 Main St', city: 'City', postalCode: '12345' },
        });
    }

    /** Places the active Order, and returns what it was charged: the tax of the product, then of the shipping. */
    async function placeOrder() {
        const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
        expect(eligibleShippingMethods.map(m => m.code)).toEqual(['flat-rate']);
        await shopClient.query(setShippingMethodDocument, {
            shippingMethods: [{ shippingMethodId: eligibleShippingMethods[0].id }],
        });
        const { activeOrder } = await shopClient.query(getActiveOrderWithPriceDataDocument);
        await shopClient.query(transitionToStateDocument, { state: 'ArrangingPayment' });
        const { addPaymentToOrder } = await shopClient.query(addPaymentDocument, {
            input: { method: 'test-payment', metadata: {} },
        });
        expect(addPaymentToOrder).toEqual(expect.objectContaining({ state: 'PaymentAuthorized' }));
        const order = addPaymentToOrder as Extract<typeof addPaymentToOrder, { __typename?: 'Order' }>;
        return {
            currencyCode: order.currencyCode,
            subTotalWithTax: order.subTotalWithTax,
            shippingWithTax: order.shippingWithTax,
            taxSummary: activeOrder!.taxSummary.map(({ taxRate, taxBase, taxTotal }) => ({
                taxRate,
                taxBase,
                taxTotal,
            })),
        };
    }

    async function expectInvalidOption(input: MarketRegionInput, option: string) {
        const error = await seedMarketRegion(await superAdminContext(), server.app, input).then(
            () => undefined,
            e => e,
        );
        expect(isSeedError(error), `expected a SeedError, got ${String(error)}`).toBe(true);
        expect(error.vendureCode).toBe('core.preset-invalid-option');
        expect(error.details.option).toBe(option);
    }

    describe('an EU and a UK Market in one Store', () => {
        let results: Awaited<ReturnType<typeof seedRegions>>;
        let variantId: string;

        beforeAll(async () => {
            results = await seedRegions(EU, UK);
            variantId = await createVariant([
                { currencyCode: CurrencyCode.EUR, price: 1190 },
                { currencyCode: CurrencyCode.GBP, price: 1200 },
            ]);
        }, TEST_SETUP_TIMEOUT_MS);

        it('gives each Market its own currency, zones, tax country and countries', async () => {
            const eu = await marketByCode(DEFAULT_MARKET_CODE);
            expect(eu).toMatchObject({ currencyCode: 'EUR', pricesIncludeTax: true, taxCountryCode: 'DE' });
            expect(eu.defaultTaxZone?.name).toBe('EU');
            expect(eu.defaultShippingZone?.name).toBe('EU');
            expect(eu.countries.map(c => c.code).sort()).toEqual(['DE', 'FR']);

            const uk = await marketByCode('uk');
            expect(uk).toMatchObject({ currencyCode: 'GBP', pricesIncludeTax: true, taxCountryCode: 'GB' });
            expect(uk.defaultTaxZone?.name).toBe('UK');
            expect(uk.defaultShippingZone?.name).toBe('UK');
            expect(uk.countries.map(c => c.code)).toEqual(['GB']);

            expect(await repo(Market).count()).toBe(2);
            expect(results.map(r => r.marketId)).toEqual([eu.id, uk.id]);
            expect(results.map(r => r.marketCode)).toEqual([DEFAULT_MARKET_CODE, 'uk']);
            expect(results[0].market).toEqual({
                currencyCode: 'EUR',
                pricesIncludeTax: true,
                taxCountryCode: 'DE',
                defaultTaxZone: 'EU',
                defaultShippingZone: 'EU',
                countries: ['DE', 'FR'],
            });
        });

        it('shares the countries, tax categories, shipping method and payment method', async () => {
            expect(await repo(Country).count()).toBe(ISO_COUNTRIES.length);
            const categories = await repo(TaxCategory).find();
            expect(categories.map(c => [c.name, c.isDefault]).sort()).toEqual([
                ['Reduced', false],
                ['Standard', true],
                ['Zero', false],
            ]);
            expect(await calculatorArgs()).toMatchObject({ rate: '500', taxByDestination: 'true' });
            expect(await repo(PaymentMethod).count()).toBe(1);
        });

        it('taxes a class that a preset lacks at its standard rate, with a notice', async () => {
            expect(await rateTable(['UK', 'DE', 'FR'])).toEqual([
                'Reduced DE 7',
                'Reduced FR 5.5',
                'Reduced UK 5',
                'Standard DE 19',
                'Standard FR 20',
                'Standard UK 20',
                'Zero DE 19',
                'Zero FR 20',
                'Zero UK 0',
            ]);
            expect(results[0].notices).toEqual([]);
            expect(results[1].notices).toEqual([
                'The "Zero" tax category is new. Zones and countries that were set up before have their standard rate in it.',
            ]);
        });

        it(
            'creates nothing when it runs again',
            async () => {
                const again = await seedRegions(EU, UK);
                for (const result of again) {
                    expect(Object.values(result.created).every(count => count === 0)).toBe(true);
                }
                expect(again.map(r => r.marketId)).toEqual(results.map(r => r.marketId));
                expect(await repo(Zone).count()).toBe(2);
                expect(await repo(TaxRate).count()).toBe(3 * 27 + 3);
            },
            TEST_SETUP_TIMEOUT_MS,
        );

        it(
            'charges the VAT of the delivery country on the products and the shipping',
            async () => {
                await startOrder(DEFAULT_MARKET_CODE, variantId);
                await shipTo('DE');
                expect(await placeOrder()).toEqual({
                    currencyCode: 'EUR',
                    subTotalWithTax: 1190,
                    shippingWithTax: 500,
                    taxSummary: [
                        { taxRate: 19, taxBase: 1000, taxTotal: 190 },
                        { taxRate: 19, taxBase: 420, taxTotal: 80 },
                    ],
                });

                // The entered price includes the DE rate: 10.00 net, plus 20%
                await startOrder(DEFAULT_MARKET_CODE, variantId);
                await shipTo('FR');
                expect(await placeOrder()).toEqual({
                    currencyCode: 'EUR',
                    subTotalWithTax: 1200,
                    shippingWithTax: 500,
                    taxSummary: [
                        { taxRate: 20, taxBase: 1000, taxTotal: 200 },
                        { taxRate: 20, taxBase: 417, taxTotal: 83 },
                    ],
                });

                await startOrder('uk', variantId);
                await shipTo('GB');
                expect(await placeOrder()).toEqual({
                    currencyCode: 'GBP',
                    subTotalWithTax: 1200,
                    shippingWithTax: 500,
                    taxSummary: [
                        { taxRate: 20, taxBase: 1000, taxTotal: 200 },
                        { taxRate: 20, taxBase: 417, taxTotal: 83 },
                    ],
                });

                const orders = await repo(Order).find({ order: { id: 'ASC' } });
                expect(orders.map(o => o.taxCountryCode)).toEqual(['DE', 'FR', 'GB']);
            },
            TEST_SETUP_TIMEOUT_MS,
        );

        it('taxes the shipping again when the delivery country changes', async () => {
            await startOrder(DEFAULT_MARKET_CODE, variantId);
            await shipTo('DE');
            const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
            await shopClient.query(setShippingMethodDocument, {
                shippingMethods: [{ shippingMethodId: eligibleShippingMethods[0].id }],
            });
            await shipTo('FR');
            const { activeOrder } = await shopClient.query(getActiveOrderWithPriceDataDocument);
            expect(activeOrder!.taxSummary.map(t => t.taxRate)).toEqual([20, 20]);
        });

        it('refuses to deliver to a country the Market does not sell to', async () => {
            for (const [marketCode, countryCode] of [
                [DEFAULT_MARKET_CODE, 'IT'],
                [DEFAULT_MARKET_CODE, 'GB'],
                ['uk', 'DE'],
            ]) {
                await startOrder(marketCode, variantId);
                await assertThrowsWithMessage(
                    () => shipTo(countryCode),
                    `The Order can't be shipped to "${countryCode}": it is not a country of its Market "${marketCode}"`,
                )();
            }
        });

        it(
            'has a clean store check, which finds a missing rate in either Market',
            async () => {
                const findingCodes = async () => {
                    const { storeReadiness } = await adminClient.query(storeReadinessDocument);
                    return storeReadiness.findings.map(finding => finding.code);
                };
                expect(await findingCodes()).toEqual(['store.auth.default-superadmin-password']);

                // IT is not a country of either Market
                for (const [name, found] of [
                    ['Standard IT', false],
                    ['Standard FR', true],
                    ['Standard UK', true],
                ] as const) {
                    const rate = await repo(TaxRate).findOneOrFail({ where: { name } });
                    const setEnabled = async (enabled: boolean) =>
                        server.app
                            .get(TaxRateService)
                            .update(await superAdminContext(), { id: rate.id, enabled });
                    await setEnabled(false);
                    expect((await findingCodes()).includes('store.tax.no-rate'), name).toBe(found);
                    await setEnabled(true);
                }
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });

    describe('input', () => {
        beforeAll(resetToEmptyDatabase, TEST_SETUP_TIMEOUT_MS);

        it('refuses a wrong option or country, and writes nothing', async () => {
            await expectInvalidOption({ ...EU, options: {} }, 'country');
            await expectInvalidOption({ ...EU, countries: ['DE', 'GB'] }, 'countries');
            // An empty list on a Market would mean every country
            await expectInvalidOption({ ...EU, countries: [] }, 'countries');
            await expectInvalidOption({ ...UK, countries: ['IE'] }, 'countries');
            expect(await repo(Zone).count()).toBe(0);
        });

        it('needs the shared base data', async () => {
            await expect(seedMarketRegion(await superAdminContext(), server.app, UK)).rejects.toThrow(
                'The uk preset needs countries which do not exist: GB. Call seedSharedBaseData() first.',
            );
        });
    });

    describe('Markets with the same preset, and all of its countries', () => {
        beforeAll(resetToEmptyDatabase, TEST_SETUP_TIMEOUT_MS);

        it(
            'share the zone, tax rates and shipping method',
            async () => {
                const [all, france] = await seedRegions(
                    { marketCode: 'eu', preset: 'eu', options: { country: 'DE' } },
                    { marketCode: 'fr', preset: 'eu', options: { country: 'FR' }, countries: ['FR'] },
                );
                expect(all.market.countries.length).toBe(27);
                expect((await marketByCode('eu')).countries.length).toBe(27);
                expect(Object.values(france.created).every(count => count === 0)).toBe(true);
                const market = await marketByCode('fr');
                expect(market.taxCountryCode).toBe('FR');
                expect(market.countries.map(c => c.code)).toEqual(['FR']);
                expect((await marketByCode('eu')).taxCountryCode).toBe('DE');
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });

    describe('a second region after applyPreset()', () => {
        beforeAll(resetToEmptyDatabase, TEST_SETUP_TIMEOUT_MS);

        it(
            'adds the missing tax classes to both, and keeps the settings of the first Market',
            async () => {
                await applyPreset(server.app, 'us');
                expect(await calculatorArgs()).not.toHaveProperty('taxByDestination');

                const ctx = await superAdminContext();
                const uk = await seedMarketRegion(ctx, server.app, UK);
                const au = await seedMarketRegion(ctx, server.app, { marketCode: 'au', preset: 'au' });

                expect(await rateTable(['US', 'UK', 'AU'])).toEqual([
                    'Reduced AU 10',
                    'Reduced UK 5',
                    'Reduced US 0',
                    'Standard AU 10',
                    'Standard UK 20',
                    'Standard US 0',
                    'Zero AU 0',
                    'Zero UK 0',
                    'Zero US 0',
                ]);
                expect(uk.notices).toContain(
                    'The "flat-rate" shipping method is taxed at the standard rate of the destination, because one fixed rate does not suit every Market.',
                );
                expect(au.notices).toEqual([
                    'The au preset has no reduced tax rate, so the "Reduced" tax category has the standard rate there.',
                ]);
                expect(await calculatorArgs()).toMatchObject({ rate: '500', taxByDestination: 'true' });

                const store = await repo(Store).findOneOrFail({
                    where: {},
                    relations: { defaultMarket: { defaultTaxZone: true } },
                });
                expect(store.defaultMarket).toMatchObject({ currencyCode: 'USD', pricesIncludeTax: false });
                expect(store.defaultMarket!.defaultTaxZone!.name).toBe('US');
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });

    describe('existing data', () => {
        beforeAll(resetToEmptyDatabase, TEST_SETUP_TIMEOUT_MS);

        it(
            'updates a Market with the code, and keeps edited rates and a shipping method with its own calculator',
            async () => {
                await seedRegions(UK);
                const ctx = await superAdminContext();
                const store = await repo(Store).findOneOrFail({ where: {} });
                await server.app.get(MarketService).update(ctx, { id: store.defaultMarketId!, code: 'eu' });
                const rate = await repo(TaxRate).findOneOrFail({ where: { name: 'Standard UK' } });
                await repo(TaxRate).update(rate.id, { value: 21 });
                const [method] = await repo(ShippingMethod).find();
                await server.app.get(ShippingMethodService).update(ctx, {
                    id: method.id,
                    calculator: { code: ownCalculator.code, arguments: [] },
                    translations: [],
                });

                const [eu] = await seedRegions({ ...EU, marketCode: 'eu' }, UK);

                expect(eu.marketId).toBe(store.defaultMarketId);
                expect(eu.notices).toContain(
                    'The "flat-rate" shipping method has a calculator of its own and was not changed. Check that it suits the eu preset.',
                );
                expect((await marketByCode('eu')).currencyCode).toBe('EUR');
                expect(await repo(Market).count()).toBe(2);
                expect((await repo(TaxRate).findOneOrFail({ where: { id: rate.id } })).value).toBe(21);
                expect((await repo(ShippingMethod).find()).map(m => m.calculator.code)).toEqual([
                    ownCalculator.code,
                ]);
            },
            TEST_SETUP_TIMEOUT_MS,
        );

        it(
            'makes an existing Standard tax category the default when there is no default',
            async () => {
                await resetToEmptyDatabase();
                await server.app
                    .get(TaxCategoryService)
                    .create(await superAdminContext(), { name: 'Standard' });

                await seedRegions(UK);

                const defaults = await repo(TaxCategory).find({ where: { isDefault: true } });
                expect(defaults.map(c => c.name)).toEqual(['Standard']);
                expect(await repo(TaxCategory).count()).toBe(3);
            },
            TEST_SETUP_TIMEOUT_MS,
        );

        it(
            'puts the standard rates in the default tax category, whatever its name',
            async () => {
                await resetToEmptyDatabase();
                const ctx = await superAdminContext();
                await server.app.get(TaxCategoryService).create(ctx, { name: 'Standard' });
                await server.app.get(TaxCategoryService).create(ctx, { name: 'Goods', isDefault: true });

                await seedRegions(UK);

                expect(await rateTable(['UK'])).toEqual(['Goods UK 20', 'Reduced UK 5', 'Zero UK 0']);
            },
            TEST_SETUP_TIMEOUT_MS,
        );
    });
});
