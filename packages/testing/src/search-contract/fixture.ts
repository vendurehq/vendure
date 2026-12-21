import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import gql from 'graphql-tag';

import { SimpleGraphQLClient } from '../simple-graphql-client';
import { createMarket, createSalesChannel, createStore } from '../utils/store-helpers';

import { SearchContractEnvironment, SearchContractFixture, SearchContractProduct } from './types';

/**
 * @description
 * The catalogue of the {@link SearchContractFixture}. Prices are net, in minor units, and the
 * Stores' prices don't include tax. Every product is global and listed in both Stores, except the
 * Blender, which Store B owns.
 *
 * | Product | SKU | Colour | Store A, USD | Store A, GBP | Store B, USD | German name |
 * | --- | --- | --- | --- | --- | --- | --- |
 * | Kettle | KETTLE-RED | red | 3000 (and a Seller offer at 3300) | 2500 | 3000 | Vertrag Wasserkocher |
 * | Kettle | KETTLE-BLUE | blue | 3500 | 2900 | 3500 | Vertrag Wasserkocher |
 * | Toaster | TOASTER | red | 5000, out of stock | 4200, out of stock | 5000, out of stock | (none) |
 * | Mug | MUG-SMALL | blue | 1000 | excluded from the Market | 1000 | Vertrag Becher |
 * | Mug | MUG-LARGE | blue | 1200, out of stock | excluded from the Market | 1200, out of stock | Vertrag Becher |
 * | Lamp | LAMP | (none) | 2000 | no price | 2000 | Vertrag Lampe |
 * | Blender | BLENDER | red | (not listed) | (not listed) | 4000 | (none) |
 *
 * Store A's Collection holds the Kettle and the Toaster. Its ONLY SalesChannel sells the Kettle
 * and the Mug, and its ALL_EXCEPT SalesChannel sells all but the Toaster. Store C lists no product
 * itself: the Seller sells the Lamp there, at 2100.
 *
 * @docsCategory testing
 * @docsPage Search plugin contract
 * @since 4.0.0
 */
export const SEARCH_CONTRACT_CATALOG = {
    prices: {
        usd: {
            'KETTLE-RED': 3000,
            'KETTLE-BLUE': 3500,
            TOASTER: 5000,
            'MUG-SMALL': 1000,
            'MUG-LARGE': 1200,
            LAMP: 2000,
        },
        gbp: { 'KETTLE-RED': 2500, 'KETTLE-BLUE': 2900, TOASTER: 4200 },
        blender: 4000,
        sellerKettleRed: 3300,
        sellerLampInStoreC: 2100,
    },
    names: {
        en: {
            kettle: 'Contract Kettle',
            toaster: 'Contract Toaster',
            mug: 'Contract Mug',
            lamp: 'Contract Lamp',
        },
        de: { kettle: 'Vertrag Wasserkocher', mug: 'Vertrag Becher', lamp: 'Vertrag Lampe' },
    },
    /** The English slugs which the cases look up */
    slugs: { lamp: 'contract-lamp' },
} as const;

type Sku = keyof typeof SEARCH_CONTRACT_CATALOG.prices.usd;

const ZONES_AND_LOCATIONS = gql`
    query SearchContractZonesAndLocations {
        zones(options: { take: 1, sort: { id: ASC } }) {
            items {
                id
            }
        }
        stockLocations(options: { take: 1, sort: { id: ASC } }) {
            items {
                id
            }
        }
    }
`;

const GLOBAL_LANGUAGES = gql`
    query SearchContractGlobalLanguages {
        globalSettings {
            availableLanguages
        }
    }
`;

const UPDATE_GLOBAL_LANGUAGES = gql`
    mutation SearchContractUpdateGlobalLanguages($input: UpdateGlobalSettingsInput!) {
        updateGlobalSettings(input: $input) {
            ... on GlobalSettings {
                id
            }
        }
    }
`;

const ASSIGN_STOCK_LOCATIONS = gql`
    mutation SearchContractAssignStockLocations($input: StockLocationsToStoresInput!) {
        assignStockLocationsToStores(input: $input) {
            id
        }
    }
`;

const CREATE_FACET = gql`
    mutation SearchContractCreateFacet($input: CreateFacetInput!) {
        createFacet(input: $input) {
            id
            values {
                id
                code
            }
        }
    }
`;

const CREATE_OPTION_GROUP = gql`
    mutation SearchContractCreateOptionGroup($input: CreateProductOptionGroupInput!) {
        createProductOptionGroup(input: $input) {
            id
            options {
                id
                code
            }
        }
    }
`;

const CREATE_PRODUCT = gql`
    mutation SearchContractCreateProduct($input: CreateProductInput!) {
        createProduct(input: $input) {
            id
        }
    }
`;

const ADD_OPTION_GROUP = gql`
    mutation SearchContractAddOptionGroup($productId: ID!, $optionGroupId: ID!) {
        addOptionGroupToProduct(productId: $productId, optionGroupId: $optionGroupId) {
            id
        }
    }
`;

const CREATE_VARIANTS = gql`
    mutation SearchContractCreateVariants($input: [CreateProductVariantInput!]!) {
        createProductVariants(input: $input) {
            id
            sku
        }
    }
`;

const UPDATE_VARIANTS = gql`
    mutation SearchContractUpdateVariants($input: [UpdateProductVariantInput!]!) {
        updateProductVariants(input: $input) {
            id
        }
    }
`;

const LIST_PRODUCTS = gql`
    mutation SearchContractListProducts($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
        }
    }
`;

const CREATE_COLLECTION = gql`
    mutation SearchContractCreateCollection($input: CreateCollectionInput!) {
        createCollection(input: $input) {
            id
        }
    }
`;

const ADD_TO_ASSORTMENT = gql`
    mutation SearchContractAddToAssortment($input: SalesChannelAssortmentInput!) {
        addToSalesChannelAssortment(input: $input) {
            id
        }
    }
`;

const ADD_MARKET_EXCLUSIONS = gql`
    mutation SearchContractAddMarketExclusions($input: MarketExclusionsInput!) {
        addMarketExclusions(input: $input) {
            id
        }
    }
`;

const CREATE_SELLER = gql`
    mutation SearchContractCreateSeller($input: CreateSellerInput!) {
        createSeller(input: $input) {
            id
        }
    }
`;

const CREATE_STOCK_LOCATION = gql`
    mutation SearchContractCreateStockLocation($input: CreateStockLocationInput!) {
        createStockLocation(input: $input) {
            id
        }
    }
`;

const CREATE_PRICE_LIST = gql`
    mutation SearchContractCreatePriceList($input: CreatePriceListInput!) {
        createPriceList(input: $input) {
            id
        }
    }
`;

const SAVE_ENTRY_CHANGES = gql`
    mutation SearchContractSaveEntryChanges($input: PriceListEntryChangesInput!) {
        savePriceListEntryChanges(input: $input) {
            saved
            failures {
                message
            }
        }
    }
`;

const CREATE_LISTING = gql`
    mutation SearchContractCreateListing($input: CreateListingInput!) {
        createListing(input: $input) {
            id
        }
    }
`;

const SET_LISTING_STATUS = gql`
    mutation SearchContractSetListingStatus($id: ID!, $status: ListingStatus!) {
        setListingStatus(id: $id, status: $status) {
            id
        }
    }
`;

const MARKET_CODES = gql`
    query SearchContractMarketCodes($storeId: ID) {
        markets(storeId: $storeId) {
            items {
                id
                code
            }
        }
    }
`;

const GLOBAL = { kind: 'GLOBAL' };

/**
 * @description
 * Creates the catalogue of the {@link SearchContractFixture} through the Admin API, and waits
 * until the search plugin has indexed it. Call it once per server, after `server.init()` and
 * `adminClient.asSuperAdmin()`. The server's initial data needs a Zone and a StockLocation. The
 * fixture creates its own Stores, so the catalogue of the initial data doesn't affect the cases.
 *
 * The admin client is left in the context it started in.
 *
 * @example
 * ```ts
 * const fixture = await setUpSearchContractFixture({ adminClient, shopClient, awaitIndexed });
 * for (const contractCase of searchContractCases) {
 *     it(contractCase.description, async () => {
 *         expect(await contractCase.run(env, fixture)).toEqual([]);
 *     });
 * }
 * ```
 *
 * @docsCategory testing
 * @docsPage Search plugin contract
 * @docsWeight 0
 * @since 4.0.0
 */
export async function setUpSearchContractFixture(
    env: SearchContractEnvironment,
): Promise<SearchContractFixture> {
    const { adminClient } = env;
    const startToken = adminClient.getSalesChannelToken();
    const startStoreHeader = adminClient.getStoreHeader();
    adminClient.setSalesChannelToken(null);
    adminClient.setStoreHeader(undefined);
    try {
        return await createFixture(env, adminClient);
    } finally {
        adminClient.setStoreHeader(startStoreHeader);
        adminClient.setSalesChannelToken(startToken);
    }
}

async function createFixture(
    env: SearchContractEnvironment,
    adminClient: SimpleGraphQLClient,
): Promise<SearchContractFixture> {
    const { zones, stockLocations } = await adminClient.query(ZONES_AND_LOCATIONS);
    const zoneId: string | undefined = zones.items[0]?.id;
    const stockLocationId: string | undefined = stockLocations.items[0]?.id;
    if (!zoneId || !stockLocationId) {
        throw new Error('setUpSearchContractFixture() needs a Zone and a StockLocation');
    }
    const languages = [LanguageCode.en, LanguageCode.de];
    const { globalSettings } = await adminClient.query(GLOBAL_LANGUAGES);
    const missing = languages.filter(code => !globalSettings.availableLanguages.includes(code));
    if (missing.length) {
        await adminClient.query(UPDATE_GLOBAL_LANGUAGES, {
            input: { availableLanguages: [...globalSettings.availableLanguages, ...missing] },
        });
    }
    const storeA = await createStore(adminClient, {
        code: 'search-contract-a',
        currencyCode: CurrencyCode.USD,
        availableLanguageCodes: languages,
    });
    const storeB = await createStore(adminClient, {
        code: 'search-contract-b',
        currencyCode: CurrencyCode.USD,
        availableLanguageCodes: languages,
    });
    await adminClient.query(ASSIGN_STOCK_LOCATIONS, {
        input: { stockLocationIds: [stockLocationId], storeIds: [storeA.storeId, storeB.storeId] },
    });
    const gbp = await createMarket(adminClient, {
        storeId: storeA.storeId,
        code: 'search-contract-a-gbp',
        currencyCode: CurrencyCode.GBP,
        availableLanguageCodes: languages,
        defaultTaxZoneId: zoneId,
        defaultShippingZoneId: zoneId,
        stockLocationIds: [stockLocationId],
    });

    const marketCode = async (storeId: string, marketId: string): Promise<string> => {
        const { markets } = await adminClient.query(MARKET_CODES, { storeId });
        return markets.items.find((market: { id: string }) => market.id === marketId).code;
    };
    const usdA = await marketCode(storeA.storeId, storeA.defaultMarketId);
    const usdB = await marketCode(storeB.storeId, storeB.defaultMarketId);

    const { createFacet } = await adminClient.query(CREATE_FACET, {
        input: {
            code: 'search-contract-colour',
            isPrivate: false,
            translations: [{ languageCode: LanguageCode.en, name: 'Colour' }],
            values: ['red', 'blue'].map(code => ({
                code: `search-contract-${code}`,
                translations: [{ languageCode: LanguageCode.en, name: code }],
            })),
        },
    });
    const facetValueId = (code: string): string =>
        createFacet.values.find((v: { code: string }) => v.code === `search-contract-${code}`).id;
    const red = facetValueId('red');
    const blue = facetValueId('blue');

    const { names } = SEARCH_CONTRACT_CATALOG;
    const kettle = await createProduct(adminClient, stockLocationId, {
        names: [names.en.kettle, names.de.kettle],
        optionGroup: { code: 'search-contract-kettle-colour', options: ['red', 'blue'] },
        variants: [
            { sku: 'KETTLE-RED', facetValueIds: [red], option: 'red' },
            { sku: 'KETTLE-BLUE', facetValueIds: [blue], option: 'blue' },
        ],
    });
    const toaster = await createProduct(adminClient, stockLocationId, {
        names: [names.en.toaster],
        variants: [{ sku: 'TOASTER', facetValueIds: [red], stockOnHand: 0 }],
    });
    const mug = await createProduct(adminClient, stockLocationId, {
        names: [names.en.mug, names.de.mug],
        optionGroup: { code: 'search-contract-mug-size', options: ['small', 'large'] },
        variants: [
            { sku: 'MUG-SMALL', facetValueIds: [blue], option: 'small' },
            { sku: 'MUG-LARGE', facetValueIds: [blue], option: 'large', stockOnHand: 0 },
        ],
    });
    const lamp = await createProduct(adminClient, stockLocationId, {
        names: [names.en.lamp, names.de.lamp],
        slug: SEARCH_CONTRACT_CATALOG.slugs.lamp,
        variants: [{ sku: 'LAMP', facetValueIds: [] }],
    });
    const shared = [kettle, toaster, mug, lamp];
    await adminClient.query(LIST_PRODUCTS, {
        input: {
            productIds: shared.map(p => p.productId),
            storeIds: [storeA.storeId, storeB.storeId],
            status: 'LISTED',
        },
    });

    // Each Store prices the shared catalogue in its own base lists
    const variantPrices = (currencies: Array<[CurrencyCode, Partial<Record<Sku, number>>]>) =>
        shared.flatMap(product =>
            Object.entries(product.variantIds).map(([sku, id]) => ({
                id,
                prices: currencies.flatMap(([currencyCode, prices]) => {
                    const price = prices[sku as Sku];
                    return price === undefined ? [] : [{ currencyCode, price }];
                }),
            })),
        );
    adminClient.setStoreHeader(storeA.storeId);
    await adminClient.query(UPDATE_VARIANTS, {
        input: variantPrices([
            [CurrencyCode.USD, SEARCH_CONTRACT_CATALOG.prices.usd],
            [CurrencyCode.GBP, SEARCH_CONTRACT_CATALOG.prices.gbp],
        ]),
    });
    await adminClient.query(ADD_MARKET_EXCLUSIONS, {
        input: { marketId: gbp.id, productIds: [mug.productId] },
    });
    const { createCollection } = await adminClient.query(CREATE_COLLECTION, {
        input: {
            translations: [
                {
                    languageCode: LanguageCode.en,
                    name: 'Search contract',
                    slug: 'search-contract',
                    description: '',
                },
            ],
            filters: [
                {
                    code: 'product-id-filter',
                    arguments: [
                        { name: 'productIds', value: JSON.stringify([kettle.productId, toaster.productId]) },
                        { name: 'combineWithAnd', value: 'true' },
                    ],
                },
            ],
        },
    });
    const onlyChannel = await createSalesChannel(adminClient, {
        storeId: storeA.storeId,
        code: 'search-contract-a-only',
        assortment: 'ONLY',
    });
    await adminClient.query(ADD_TO_ASSORTMENT, {
        input: { salesChannelId: onlyChannel.id, productIds: [kettle.productId, mug.productId] },
    });
    const exceptChannel = await createSalesChannel(adminClient, {
        storeId: storeA.storeId,
        code: 'search-contract-a-except',
        assortment: 'ALL_EXCEPT',
    });
    await adminClient.query(ADD_TO_ASSORTMENT, {
        input: { salesChannelId: exceptChannel.id, productIds: [toaster.productId] },
    });

    adminClient.setStoreHeader(storeB.storeId);
    await adminClient.query(UPDATE_VARIANTS, {
        input: variantPrices([[CurrencyCode.USD, SEARCH_CONTRACT_CATALOG.prices.usd]]),
    });
    // Created in Store B's context, so Store B owns it
    const blender = await createProduct(adminClient, stockLocationId, {
        ownedByContext: true,
        names: ['Contract Blender'],
        variants: [
            {
                sku: 'BLENDER',
                facetValueIds: [red],
                price: SEARCH_CONTRACT_CATALOG.prices.blender,
            },
        ],
    });

    adminClient.setStoreHeader(undefined);
    // Store C sells no global product itself: its catalog is the Seller's Lamp alone
    const storeC = await createStore(adminClient, {
        code: 'search-contract-c',
        currencyCode: CurrencyCode.USD,
    });
    const seller = await createSellerOffer(adminClient, {
        storeAId: storeA.storeId,
        storeCId: storeC.storeId,
        kettleRedId: kettle.variantIds['KETTLE-RED'],
        lampId: lamp.variantIds.LAMP,
    });
    await env.awaitIndexed();

    return {
        storeA: { storeId: storeA.storeId, token: storeA.token },
        storeB: { storeId: storeB.storeId, token: storeB.token },
        storeC: { storeId: storeC.storeId, token: storeC.token },
        marketsA: {
            usd: { id: storeA.defaultMarketId, code: usdA, currencyCode: CurrencyCode.USD },
            gbp: { id: gbp.id, code: gbp.code, currencyCode: CurrencyCode.GBP },
        },
        marketB: { id: storeB.defaultMarketId, code: usdB, currencyCode: CurrencyCode.USD },
        onlyChannelA: { id: onlyChannel.id, token: onlyChannel.token },
        exceptChannelA: { id: exceptChannel.id, token: exceptChannel.token },
        products: { kettle, toaster, mug, lamp, blender },
        facetValues: { red, blue },
        collectionA: createCollection.id,
        seller,
    };
}

interface ProductSpec {
    /** The English name, then the German one if it has one */
    names: string[];
    /** The English slug; by default, one made from the English name */
    slug?: string;
    /** Leaves the owner to the context (the active Store) instead of making the product global */
    ownedByContext?: boolean;
    optionGroup?: { code: string; options: string[] };
    variants: Array<{
        sku: string;
        facetValueIds: string[];
        option?: string;
        stockOnHand?: number;
        price?: number;
    }>;
}

/**
 * Creates a product with its variants. A global context has no Store, so no default StockLocation:
 * the stock of a global product goes to `stockLocationId`.
 */
async function createProduct(
    adminClient: SimpleGraphQLClient,
    stockLocationId: string,
    spec: ProductSpec,
): Promise<SearchContractProduct> {
    const [en, de] = spec.names;
    const translation = (languageCode: LanguageCode, name: string, slug?: string) => ({
        languageCode,
        name,
        slug: slug ?? name.toLowerCase().replace(/\s+/g, '-'),
        description: name,
    });
    const { createProduct: product } = await adminClient.query(CREATE_PRODUCT, {
        input: {
            ...(spec.ownedByContext ? {} : { owner: GLOBAL }),
            translations: [
                translation(LanguageCode.en, en, spec.slug),
                ...(de ? [translation(LanguageCode.de, de)] : []),
            ],
        },
    });
    const optionIds = new Map<string, string>();
    if (spec.optionGroup) {
        const { createProductOptionGroup } = await adminClient.query(CREATE_OPTION_GROUP, {
            input: {
                ...(spec.ownedByContext ? {} : { owner: GLOBAL }),
                code: spec.optionGroup.code,
                translations: [{ languageCode: LanguageCode.en, name: spec.optionGroup.code }],
                options: spec.optionGroup.options.map(code => ({
                    code,
                    translations: [{ languageCode: LanguageCode.en, name: code }],
                })),
            },
        });
        for (const option of createProductOptionGroup.options) {
            optionIds.set(option.code, option.id);
        }
        await adminClient.query(ADD_OPTION_GROUP, {
            productId: product.id,
            optionGroupId: createProductOptionGroup.id,
        });
    }
    const { createProductVariants } = await adminClient.query(CREATE_VARIANTS, {
        input: spec.variants.map(variant => ({
            productId: product.id,
            sku: variant.sku,
            facetValueIds: variant.facetValueIds,
            optionIds: variant.option ? [optionIds.get(variant.option)] : [],
            translations: [{ languageCode: LanguageCode.en, name: variant.sku }],
            ...(spec.ownedByContext
                ? { stockOnHand: variant.stockOnHand ?? 100 }
                : { stockLevels: [{ stockLocationId, stockOnHand: variant.stockOnHand ?? 100 }] }),
            trackInventory: 'TRUE',
            ...(variant.price === undefined ? {} : { price: variant.price }),
        })),
    });
    const variantIds: Record<string, string> = {};
    for (const variant of createProductVariants as Array<{ id: string; sku: string }>) {
        variantIds[variant.sku] = variant.id;
    }
    return { productId: product.id, variantIds };
}

/**
 * A Seller with an approved Listing of the red Kettle in Store A, priced above the Store's own
 * offer, so the buy box stays the Store's whatever the offer selection strategy, and one of the
 * Lamp in Store C, which sells nothing else.
 */
async function createSellerOffer(
    adminClient: SimpleGraphQLClient,
    ids: { storeAId: string; storeCId: string; kettleRedId: string; lampId: string },
): Promise<{ id: string; listingId: string }> {
    const { createSeller } = await adminClient.query(CREATE_SELLER, {
        input: { name: 'Search contract seller' },
    });
    const owner = { kind: 'SELLER', sellerId: createSeller.id };
    const { createStockLocation } = await adminClient.query(CREATE_STOCK_LOCATION, {
        input: { name: 'Search contract seller', owner },
    });
    // The Seller's offers are in stock, so they count whatever the offer selection strategy
    await adminClient.query(UPDATE_VARIANTS, {
        input: [ids.kettleRedId, ids.lampId].map(id => ({
            id,
            stockLevels: [{ stockLocationId: createStockLocation.id, stockOnHand: 100 }],
        })),
    });
    const { createPriceList } = await adminClient.query(CREATE_PRICE_LIST, {
        input: {
            owner,
            name: 'Search contract seller',
            code: 'search-contract-seller-usd',
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            isBase: true,
        },
    });
    const { prices } = SEARCH_CONTRACT_CATALOG;
    const { savePriceListEntryChanges } = await adminClient.query(SAVE_ENTRY_CHANGES, {
        input: {
            upserts: [
                { productVariantId: ids.kettleRedId, type: 'FIXED_PRICE', price: prices.sellerKettleRed },
                { productVariantId: ids.lampId, type: 'FIXED_PRICE', price: prices.sellerLampInStoreC },
            ].map(entry => ({ priceListId: createPriceList.id, entry })),
        },
    });
    if (!savePriceListEntryChanges.saved) {
        throw new Error(
            savePriceListEntryChanges.failures
                .map((failure: { message: string }) => failure.message)
                .join('; '),
        );
    }
    const approvedListing = async (productVariantId: string, storeId: string): Promise<string> => {
        const { createListing } = await adminClient.query(CREATE_LISTING, {
            input: { productVariantId, storeId, sellerId: createSeller.id },
        });
        await adminClient.query(SET_LISTING_STATUS, { id: createListing.id, status: 'APPROVED' });
        return createListing.id;
    };
    const listingId = await approvedListing(ids.kettleRedId, ids.storeAId);
    await approvedListing(ids.lampId, ids.storeCId);
    return { id: createSeller.id, listingId };
}
