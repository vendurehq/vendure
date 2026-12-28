import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode } from '@vendure/common/lib/generated-types';
import {
    DefaultJobQueuePlugin,
    DefaultSearchPlugin,
    defaultShippingCalculator,
    Facet,
    FacetService,
    LanguageCode,
    mergeConfig,
    RequestContextService,
    TransactionalConnection,
    TranslatorService,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import * as DE_CATALOG from '../src/i18n/messages/de.json';
import * as JA from '../src/i18n/messages/ja.json';

import * as DE from './fixtures/i18n/de.json';
import * as EN from './fixtures/i18n/en.json';
import {
    CUSTOM_ERROR_MESSAGE_TRANSLATION,
    shippingCalculatorTranslations,
    TRANSLATED_SHIPPING_CALCULATOR_CODE,
    TranslationTestPlugin,
} from './fixtures/test-plugins/translation-test-plugin';
import { reindexDocument, searchProductsAdminDocument } from './graphql/admin-definitions';
import {
    createFacetDocument,
    createProductDocument,
    getFacetWithValuesDocument,
    getProductSimpleDocument,
    updateGlobalSettingsDocument,
    updateProductDocument,
} from './graphql/shared-definitions';
import { awaitRunningJobs } from './utils/await-running-jobs';
import { listProductsInStores, updateDefaultMarket } from './utils/store-catalog-listing';

describe('Translation', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [TranslationTestPlugin, DefaultSearchPlugin, DefaultJobQueuePlugin],
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 0,
        });
        await adminClient.asSuperAdmin();
        // With several Stores, a request names its Store: the default one, unless a test names another
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    describe('translations added manualy', () => {
        it('shall receive custom error message', async () => {
            const { customErrorMessage } = await adminClient.query(gql(CUSTOM_ERROR));
            expect(customErrorMessage.errorCode).toBe('CUSTOM_ERROR');
            expect(customErrorMessage.message).toBe(CUSTOM_ERROR_MESSAGE_TRANSLATION);
        });

        it('shall receive german error message', async () => {
            const { customErrorMessage } = await adminClient.query(
                gql(CUSTOM_ERROR),
                {},
                { languageCode: LanguageCode.de },
            );
            expect(customErrorMessage.errorCode).toBe('CUSTOM_ERROR');
            expect(customErrorMessage.message).toBe('DE_' + CUSTOM_ERROR_MESSAGE_TRANSLATION);
        });
    });

    describe('translation added by file', () => {
        it('shall receive custom error message', async () => {
            const { newErrorMessage } = await adminClient.query(gql(NEW_ERROR));
            expect(newErrorMessage.errorCode).toBe('NEW_ERROR');
            expect(newErrorMessage.message).toBe(EN.errorResult.NEW_ERROR);
        });

        it('shall receive german error message', async () => {
            const { newErrorMessage } = await adminClient.query(
                gql(NEW_ERROR),
                {},
                { languageCode: LanguageCode.de },
            );
            expect(newErrorMessage.errorCode).toBe('NEW_ERROR');
            expect(newErrorMessage.message).toBe(DE.errorResult.NEW_ERROR);
        });
    });

    // https://github.com/vendurehq/vendure/issues/4823
    describe('unsupported language codes', () => {
        it('falls back to English for arbitrary language codes', async () => {
            const { customErrorMessage } = await adminClient.query(
                gql(CUSTOM_ERROR),
                {},
                { languageCode: 'xx-unsupported' },
            );
            expect(customErrorMessage.message).toBe(CUSTOM_ERROR_MESSAGE_TRANSLATION);
        });
    });

    // https://github.com/vendurehq/vendure/issues/4820
    describe('configurable operation translations', () => {
        const de = shippingCalculatorTranslations.de;

        async function getCalculator(languageCode?: LanguageCode) {
            const { shippingCalculators } = await adminClient.query(
                gql(SHIPPING_CALCULATORS),
                {},
                languageCode ? { languageCode } : undefined,
            );
            return shippingCalculators.find((c: any) => c.code === TRANSLATED_SHIPPING_CALCULATOR_CODE);
        }

        it('resolves the inline English strings by default', async () => {
            const calculator = await getCalculator();
            expect(calculator.description).toBe('Translated shipping calculator');
            expect(calculator.args[0].label).toBe('Mode');
            expect(calculator.args[0].ui.options[0].label).toEqual([
                { languageCode: LanguageCode.en, value: 'Automatic' },
            ]);
        });

        it('resolves the catalog strings for the requested language', async () => {
            const calculator = await getCalculator(LanguageCode.de);
            expect(calculator.description).toBe(de.description);
            expect(calculator.args[0].label).toBe(de.modeLabel);
            // Option labels keep every language, because the Admin UI picks the matching one
            // itself rather than being sent a single resolved string.
            expect(calculator.args[0].ui.options[0].label).toEqual([
                { languageCode: LanguageCode.en, value: 'Automatic' },
                { languageCode: LanguageCode.de, value: de.autoOptionLabel },
            ]);
        });

        it('does not carry a resolved language over into the next request', async () => {
            // The `ui` config is part of the long-lived shipping calculator instance, so resolving
            // option labels in place would leave every later request stuck on German.
            await getCalculator(LanguageCode.de);
            const calculator = await getCalculator(LanguageCode.en);

            expect(calculator.description).toBe('Translated shipping calculator');
            expect(calculator.args[0].ui.options[0].label).toEqual([
                { languageCode: LanguageCode.en, value: 'Automatic' },
            ]);
        });

        it("resolves a core operation against core's own shipped catalog", async () => {
            // Japanese exists only in the catalog, so a key path which does not match the
            // operation resolves to English instead of failing, and would go unnoticed.
            const { shippingCalculators } = await adminClient.query(
                gql(SHIPPING_CALCULATORS),
                {},
                { languageCode: LanguageCode.ja },
            );
            const calculator = shippingCalculators.find(
                (c: any) => c.code === defaultShippingCalculator.code,
            );
            const ja = JA.configurableOperation.ShippingCalculator['default-shipping-calculator'];

            expect(calculator.description).toBe(ja.description);
            expect(calculator.args.find((a: any) => a.name === 'rate').label).toBe(ja.args.rate.label);
            expect(calculator.args.find((a: any) => a.name === 'includesTax').ui.options).toContainEqual(
                expect.objectContaining({
                    value: 'auto',
                    label: expect.arrayContaining([
                        { languageCode: LanguageCode.ja, value: ja.args.includesTax.options.auto.label },
                    ]),
                }),
            );
        });

        describe('Accept-Language', () => {
            afterEach(() => {
                adminClient.setHeader('Accept-Language', null);
            });

            async function getDefaultCalculator(languageCode: LanguageCode) {
                const { shippingCalculators } = await adminClient.query(
                    gql(SHIPPING_CALCULATORS),
                    {},
                    { languageCode },
                );
                return shippingCalculators.find((c: any) => c.code === defaultShippingCalculator.code);
            }

            it('resolves against the header rather than the content language', async () => {
                // An administrator reading the Admin UI in Japanese while editing the German
                // translation of their catalog should still read Japanese here.
                adminClient.setHeader('Accept-Language', 'ja');
                const calculator = await getDefaultCalculator(LanguageCode.de);
                const ja = JA.configurableOperation.ShippingCalculator['default-shipping-calculator'];

                expect(calculator.description).toBe(ja.description);
                expect(calculator.args.find((a: any) => a.name === 'rate').label).toBe(ja.args.rate.label);
            });

            it('merges an option label under the language the header asked for', async () => {
                adminClient.setHeader('Accept-Language', 'ja');
                const calculator = await getDefaultCalculator(LanguageCode.de);
                const ja = JA.configurableOperation.ShippingCalculator['default-shipping-calculator'];

                expect(calculator.args.find((a: any) => a.name === 'includesTax').ui.options).toContainEqual(
                    expect.objectContaining({
                        value: 'auto',
                        label: expect.arrayContaining([
                            {
                                languageCode: LanguageCode.ja,
                                value: ja.args.includesTax.options.auto.label,
                            },
                        ]),
                    }),
                );
            });

            it('honours the quality order of a multi-language header', async () => {
                // Both languages ship a catalog and the preferred one comes second, so a parser
                // which ignored the weights would resolve to German and fail here.
                adminClient.setHeader('Accept-Language', 'de;q=0.8, ja;q=0.9');
                const calculator = await getDefaultCalculator(LanguageCode.en);

                expect(calculator.description).toBe(
                    JA.configurableOperation.ShippingCalculator['default-shipping-calculator'].description,
                );
                expect(calculator.description).not.toBe(
                    DE_CATALOG.configurableOperation.ShippingCalculator['default-shipping-calculator']
                        .description,
                );
            });

            it('falls back to the content language when the header names nothing we have', async () => {
                // `xx` is a well-formed tag, so it survives parsing and is only exhausted at the
                // catalog lookup — which is the fallback this covers.
                adminClient.setHeader('Accept-Language', 'xx');
                const calculator = await getDefaultCalculator(LanguageCode.ja);

                expect(calculator.description).toBe(
                    JA.configurableOperation.ShippingCalculator['default-shipping-calculator'].description,
                );
            });
        });
    });

    describe('default language fallback', () => {
        const STORE_TOKEN = 'german-store-token';
        let facetId: string;
        let storeFacetId: string;

        // The owner of a Facet decides which Store reads it, so each Store gets its own copy.
        // The facet has no French translation, so a French read falls back.
        async function createLanguageFallbackFacet(token: string) {
            adminClient.setSalesChannelToken(token);
            const { createFacet } = await adminClient.query(createFacetDocument, {
                input: {
                    code: 'language-fallback',
                    isPrivate: false,
                    translations: [
                        { languageCode: LanguageCode.en, name: 'Colour' },
                        { languageCode: LanguageCode.de, name: 'Farbe' },
                    ],
                },
            });
            return createFacet.id;
        }

        beforeAll(async () => {
            await adminClient.query(updateGlobalSettingsDocument, {
                input: { availableLanguages: [LanguageCode.en, LanguageCode.de, LanguageCode.fr] },
            });
            facetId = await createLanguageFallbackFacet(E2E_DEFAULT_CHANNEL_TOKEN);
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await createStore(adminClient, {
                code: 'german-store',
                token: STORE_TOKEN,
                defaultLanguageCode: LanguageCode.de,
                availableLanguageCodes: [LanguageCode.en, LanguageCode.de, LanguageCode.fr],
                currencyCode: CurrencyCode.EUR,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            storeFacetId = await createLanguageFallbackFacet(STORE_TOKEN);
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });

        afterEach(() => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        });

        describe('in a Store without the requested language', () => {
            // The Store offers en and de, so the search index has no French rows to read
            const SEARCH_STORE_TOKEN = 'german-search-store-token';
            let otherProductId: string;

            beforeAll(async () => {
                await adminClient.query(updateProductDocument, {
                    input: {
                        id: 'T_1',
                        translations: [
                            {
                                languageCode: LanguageCode.de,
                                name: 'Laptop DE',
                                slug: 'gemeinsam',
                                description: '',
                            },
                        ],
                    },
                });
                const { createProduct } = await adminClient.query(createProductDocument, {
                    input: {
                        translations: [
                            {
                                languageCode: LanguageCode.en,
                                name: 'Other',
                                slug: 'gemeinsam',
                                description: '',
                            },
                        ],
                    },
                });
                otherProductId = createProduct.id;
                const { storeId } = await createStore(adminClient, {
                    code: 'german-search-store',
                    token: SEARCH_STORE_TOKEN,
                    defaultLanguageCode: LanguageCode.de,
                    availableLanguageCodes: [LanguageCode.en, LanguageCode.de],
                    currencyCode: CurrencyCode.EUR,
                    pricesIncludeTax: true,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                });
                await listProductsInStores(adminClient, ['T_1', otherProductId], [storeId]);
                adminClient.setSalesChannelToken(SEARCH_STORE_TOKEN);
                await adminClient.query(reindexDocument);
                await awaitRunningJobs(adminClient);
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            });

            it('searches in the default language of the Store', async () => {
                adminClient.setSalesChannelToken(SEARCH_STORE_TOKEN);
                const { search } = await adminClient.query(
                    searchProductsAdminDocument,
                    { input: { term: 'laptop', groupByProduct: true } },
                    { languageCode: LanguageCode.fr },
                );

                expect(search.items.map(i => i.productName)).toEqual(['Laptop DE']);
            });

            it('resolves a slug in the default language of the Store first', async () => {
                // T_1 has the slug in German, the other Product in English
                adminClient.setSalesChannelToken(SEARCH_STORE_TOKEN);
                const { product } = await adminClient.query(
                    getProductSimpleDocument,
                    { slug: 'gemeinsam' },
                    { languageCode: LanguageCode.fr },
                );

                expect(product?.id).toBe('T_1');
            });
        });

        it("falls back to the default language of the context's Store", async () => {
            adminClient.setSalesChannelToken(STORE_TOKEN);
            const { facet } = await adminClient.query(
                getFacetWithValuesDocument,
                { id: storeFacetId },
                { languageCode: LanguageCode.fr },
            );

            expect(facet?.name).toBe('Farbe');
        });

        describe('with a default Store whose language differs from the config', () => {
            const updateStoreLanguageDocument = gql`
                mutation UpdateStoreLanguage($input: UpdateStoreInput!) {
                    updateStore(input: $input) {
                        ... on Store {
                            id
                        }
                    }
                }
            `;

            beforeAll(async () => {
                // The language of the Store, which the Store's default Market also takes
                await adminClient.query(updateStoreLanguageDocument, {
                    input: { id: 'T_1', defaultLanguageCode: LanguageCode.de },
                });
                await updateDefaultMarket(adminClient, 'T_1', {
                    defaultLanguageCode: LanguageCode.de,
                    availableLanguageCodes: [LanguageCode.en, LanguageCode.de, LanguageCode.fr],
                });
            });

            afterAll(async () => {
                await adminClient.query(updateStoreLanguageDocument, {
                    input: { id: 'T_1', defaultLanguageCode: LanguageCode.en },
                });
                await updateDefaultMarket(adminClient, 'T_1', { defaultLanguageCode: LanguageCode.en });
            });

            it("a global context with the default Store uses that Store's language", async () => {
                // With two Stores, a request names the default Store in the Store header
                adminClient.setStoreHeader('T_1');
                const { facet } = await adminClient.query(
                    getFacetWithValuesDocument,
                    { id: facetId },
                    { languageCode: LanguageCode.fr },
                );

                adminClient.setStoreHeader(undefined);
                expect(facet?.name).toBe('Farbe');
            });

            it("a global context without a Store uses the config's default language", async () => {
                // A Facet of the default Store is not global, so this test creates a global one.
                adminClient.setSalesChannelToken(null);
                await adminClient.query(createFacetDocument, {
                    input: {
                        code: 'language-fallback',
                        isPrivate: false,
                        translations: [
                            { languageCode: LanguageCode.en, name: 'Colour' },
                            { languageCode: LanguageCode.de, name: 'Farbe' },
                        ],
                    },
                });
                // There are two Stores, so an explicitly global context has none.
                const ctx = await server.app.get(RequestContextService).create({
                    apiType: 'admin',
                    isGlobal: true,
                    languageCode: LanguageCode.fr,
                });
                expect(ctx.store).toBeUndefined();

                const byCode = await server.app
                    .get(FacetService)
                    .findByCode(ctx, 'language-fallback', LanguageCode.fr);
                expect(byCode?.name).toBe('Colour');

                const facet = await server.app
                    .get(TransactionalConnection)
                    .getRepository(ctx, Facet)
                    .findOneOrFail({
                        where: { code: 'language-fallback' },
                        relations: { translations: true },
                    });
                expect(server.app.get(TranslatorService).translate(facet, ctx).name).toBe('Colour');
            });
        });
    });
});

const CUSTOM_ERROR = `
    query CustomError {
        customErrorMessage {
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;

const SHIPPING_CALCULATORS = `
    query ShippingCalculators {
        shippingCalculators {
            code
            description
            args {
                name
                label
                ui
            }
        }
    }
`;

const NEW_ERROR = `
    query NewError {
        newErrorMessage {
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;
