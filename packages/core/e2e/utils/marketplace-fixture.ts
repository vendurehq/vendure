import {
    CurrencyCode,
    LanguageCode,
    ListingStatus,
    OwnerKind,
    PriceListEntryType,
    StoreListingStatus,
} from '@vendure/common/lib/generated-types';
import { createStore, E2E_DEFAULT_SALES_CHANNEL_TOKEN, SimpleGraphQLClient } from '@vendure/testing';

import { graphql } from '../graphql/graphql-admin';
import {
    createProductDocument,
    createProductVariantsDocument,
    updateProductVariantsDocument,
} from '../graphql/shared-definitions';

import { setProductsStoreListingDocument } from './store-catalog-listing';
import { assignStockLocationsToStores } from './store-stock-locations';

/**
 * The marketplace of the RFC's worked example "Marketplace with the shop's own stock" (section 7):
 *
 * - Store MegaMart sells a kettle from its own warehouse at €30: a global Product, listed by the
 *   shop, with €30 in MegaMart's base list.
 * - Sellers Acme and Bolt each have a stock location and a base list in EUR, pricing the kettle at
 *   €27 and €29, and an APPROVED Listing of the kettle in MegaMart.
 * - A second Store, Outlet, sells only global products it selects, and not the kettle. It is where
 *   "a seller in two Stores" is tested.
 *
 * Later steps of the marketplace suite extend this fixture rather than fork it.
 */
export interface MarketplaceFixture {
    megaMart: MarketplaceStore;
    outlet: MarketplaceStore;
    kettle: { productId: string; variantId: string };
    acme: MarketplaceSeller;
    bolt: MarketplaceSeller;
}

export interface MarketplaceStore {
    id: string;
    /** The token of the Store's default SalesChannel */
    token: string;
}

export interface MarketplaceSeller {
    id: string;
    stockLocationId: string;
    baseListId: string;
    /** The Seller's Listing of the kettle in MegaMart */
    kettleListingId: string;
}

export const MARKETPLACE_PRICES = { shop: 3000, acme: 2700, bolt: 2900 } as const;

export const createSellerDocument = graphql(`
    mutation MarketplaceCreateSeller($input: CreateSellerInput!) {
        createSeller(input: $input) {
            id
        }
    }
`);

const createStockLocationDocument = graphql(`
    mutation MarketplaceCreateStockLocation($input: CreateStockLocationInput!) {
        createStockLocation(input: $input) {
            id
        }
    }
`);

export const createPriceListDocument = graphql(`
    mutation MarketplaceCreatePriceList($input: CreatePriceListInput!) {
        createPriceList(input: $input) {
            id
        }
    }
`);

export const upsertEntriesDocument = graphql(`
    mutation MarketplaceUpsertEntries($priceListId: ID!, $entries: [CreatePriceListEntryInput!]!) {
        upsertPriceListEntries(priceListId: $priceListId, entries: $entries) {
            id
        }
    }
`);

export const createListingDocument = graphql(`
    mutation MarketplaceCreateListing($input: CreateListingInput!) {
        createListing(input: $input) {
            id
            productVariantId
            storeId
            sellerId
            status
        }
    }
`);

export const setListingStatusDocument = graphql(`
    mutation MarketplaceSetListingStatus($id: ID!, $status: ListingStatus!) {
        setListingStatus(id: $id, status: $status) {
            id
            status
        }
    }
`);

/**
 * Creates the marketplace as a SuperAdmin in the default Store, and leaves the client there.
 */
export async function setUpMarketplace(adminClient: SimpleGraphQLClient): Promise<MarketplaceFixture> {
    adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    const megaMart = await createMarketplaceStore(adminClient, 'megamart');
    const outlet = await createMarketplaceStore(adminClient, 'outlet');
    // A new Store has no StockLocation: the shop's stock in MegaMart is kept in the default one
    await assignStockLocationsToStores(adminClient, ['T_1'], [megaMart.id]);

    // The kettle is a global Product, which Sellers can list
    const { createProduct } = await adminClient.query(createProductDocument, {
        input: {
            owner: { kind: OwnerKind.GLOBAL },
            translations: [
                {
                    languageCode: LanguageCode.en,
                    name: 'Kettle',
                    slug: 'kettle',
                    description: 'A kettle',
                },
            ],
        },
    });
    const { createProductVariants } = await adminClient.query(createProductVariantsDocument, {
        input: [
            {
                productId: createProduct.id,
                sku: 'KETTLE',
                translations: [{ languageCode: LanguageCode.en, name: 'Kettle' }],
                stockOnHand: 100,
            },
        ],
    });
    const variant = createProductVariants[0];
    if (!variant) {
        throw new Error('Could not create the kettle variant');
    }
    const variantId = variant.id;
    await adminClient.query(setProductsStoreListingDocument, {
        input: { productIds: [createProduct.id], storeIds: [megaMart.id], status: StoreListingStatus.LISTED },
    });
    adminClient.setSalesChannelToken(megaMart.token);
    await adminClient.query(updateProductVariantsDocument, {
        input: [{ id: variantId, price: MARKETPLACE_PRICES.shop, stockOnHand: 100 }],
    });
    adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

    const acme = await createSeller(adminClient, 'Acme', variantId, MARKETPLACE_PRICES.acme, megaMart.id);
    const bolt = await createSeller(adminClient, 'Bolt', variantId, MARKETPLACE_PRICES.bolt, megaMart.id);
    return {
        megaMart,
        outlet,
        kettle: { productId: createProduct.id, variantId },
        acme,
        bolt,
    };
}

async function createMarketplaceStore(
    adminClient: SimpleGraphQLClient,
    code: string,
): Promise<MarketplaceStore> {
    const { storeId } = await createStore(adminClient, {
        code,
        token: code,
        defaultLanguageCode: LanguageCode.en,
        currencyCode: CurrencyCode.EUR,
        pricesIncludeTax: true,
        defaultShippingZoneId: 'T_1',
        defaultTaxZoneId: 'T_1',
    });
    return { id: storeId, token: code };
}

async function createSeller(
    adminClient: SimpleGraphQLClient,
    name: string,
    kettleVariantId: string,
    kettlePrice: number,
    megaMartId: string,
): Promise<MarketplaceSeller> {
    const code = name.toLowerCase();
    // A Seller's own entities are created in a global context, where a global admin acts for the Seller
    adminClient.setSalesChannelToken(null);
    const { createSeller: seller } = await adminClient.query(createSellerDocument, { input: { name } });
    const owner = { kind: OwnerKind.SELLER, sellerId: seller.id };
    const { createStockLocation } = await adminClient.query(createStockLocationDocument, {
        input: { name: `${name} warehouse`, owner },
    });
    const { createPriceList } = await adminClient.query(createPriceListDocument, {
        input: {
            owner,
            name: `${name} prices`,
            code: `${code}-base-eur`,
            currencyCode: CurrencyCode.EUR,
            pricesIncludeTax: true,
            isBase: true,
        },
    });
    const { createListing } = await adminClient.query(createListingDocument, {
        input: { productVariantId: kettleVariantId, storeId: megaMartId, sellerId: seller.id },
    });
    await adminClient.query(upsertEntriesDocument, {
        priceListId: createPriceList.id,
        entries: [
            { productVariantId: kettleVariantId, type: PriceListEntryType.FIXED_PRICE, price: kettlePrice },
        ],
    });
    await adminClient.query(setListingStatusDocument, {
        id: createListing.id,
        status: ListingStatus.APPROVED,
    });
    adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    return {
        id: seller.id,
        stockLocationId: createStockLocation.id,
        baseListId: createPriceList.id,
        kettleListingId: createListing.id,
    };
}
