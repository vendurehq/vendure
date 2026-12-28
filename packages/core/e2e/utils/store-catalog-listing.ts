/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { StoreListingStatus } from '@vendure/common/lib/generated-types';
import { SimpleGraphQLClient } from '@vendure/testing';

import { graphql, VariablesOf } from '../graphql/graphql-admin';

export const setProductsStoreListingDocument = graphql(`
    mutation CatalogListingSetProducts($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
            storeId
            status
        }
    }
`);

export const setProductVariantsStoreListingDocument = graphql(`
    mutation CatalogListingSetVariants($input: SetProductVariantsStoreListingInput!) {
        setProductVariantsStoreListing(input: $input) {
            productVariantId
            storeId
            status
        }
    }
`);

export const setCollectionsStoreListingDocument = graphql(`
    mutation CatalogListingSetCollections($input: SetCollectionsStoreListingInput!) {
        setCollectionsStoreListing(input: $input) {
            id
        }
    }
`);

export const updateStoreDocument = graphql(`
    mutation CatalogListingUpdateStore($input: UpdateStoreInput!) {
        updateStore(input: $input) {
            id
            defaultMarket {
                id
            }
        }
    }
`);

export const updateMarketDocument = graphql(`
    mutation CatalogListingUpdateMarket($input: UpdateMarketInput!) {
        updateMarket(input: $input) {
            id
            defaultLanguageCode
        }
    }
`);

const defaultMarketDocument = graphql(`
    query CatalogListingDefaultMarket($id: ID!) {
        store(id: $id) {
            defaultMarket {
                id
            }
        }
    }
`);

/** Lists the Products, with all their variants, in the Stores. */
export async function listProductsInStores(
    client: SimpleGraphQLClient,
    productIds: string[],
    storeIds: string[],
    status: StoreListingStatus = StoreListingStatus.LISTED,
) {
    const { setProductsStoreListing } = await client.query(setProductsStoreListingDocument, {
        input: { productIds, storeIds, status },
    });
    return setProductsStoreListing;
}

/** Takes the Products out of the Stores. */
export function unlistProductsFromStores(
    client: SimpleGraphQLClient,
    productIds: string[],
    storeIds: string[],
) {
    return listProductsInStores(client, productIds, storeIds, StoreListingStatus.NOT_LISTED);
}

/** Lists, or with `status` pauses or unlists, the shop's offer of the variants in the Stores. */
export async function listVariantsInStores(
    client: SimpleGraphQLClient,
    productVariantIds: string[],
    storeIds: string[],
    status: StoreListingStatus = StoreListingStatus.LISTED,
) {
    const { setProductVariantsStoreListing } = await client.query(setProductVariantsStoreListingDocument, {
        input: { productVariantIds, storeIds, status },
    });
    return setProductVariantsStoreListing;
}

/** Takes the variants out of the Stores. */
export function unlistVariantsFromStores(
    client: SimpleGraphQLClient,
    productVariantIds: string[],
    storeIds: string[],
) {
    return listVariantsInStores(client, productVariantIds, storeIds, StoreListingStatus.NOT_LISTED);
}

export async function listCollectionsInStores(
    client: SimpleGraphQLClient,
    collectionIds: string[],
    storeIds: string[],
    status: StoreListingStatus = StoreListingStatus.LISTED,
) {
    const { setCollectionsStoreListing } = await client.query(setCollectionsStoreListingDocument, {
        input: { collectionIds, storeIds, status },
    });
    return setCollectionsStoreListing;
}

/** Updates the default Market of a Store, which holds its currency and price settings. */
export async function updateDefaultMarket(
    client: SimpleGraphQLClient,
    storeId: string,
    input: Omit<VariablesOf<typeof updateMarketDocument>['input'], 'id'>,
) {
    const { store } = await client.query(defaultMarketDocument, { id: storeId });
    if (!store) {
        throw new Error(`The Store ${storeId} was not found`);
    }
    return client.query(updateMarketDocument, { input: { ...input, id: store.defaultMarket.id } });
}
