import { graphql } from '@/vdb/graphql/graphql.js';

export const productStoreListingsDocument = graphql(`
    query ProductStoreListings($productId: ID!, $options: StoreListingListOptions) {
        productStoreListings(productId: $productId, options: $options) {
            items {
                productId
                storeId
                storeCode
                status
                implicit
                variants {
                    listed
                    paused
                    notListed
                }
                pendingSellerListings
            }
            totalItems
        }
    }
`);

export const productVariantStoreListingsDocument = graphql(`
    query ProductVariantStoreListings($productVariantId: ID!, $options: StoreListingListOptions) {
        productVariantStoreListings(productVariantId: $productVariantId, options: $options) {
            items {
                productVariantId
                storeId
                storeCode
                status
                implicit
                sellerListings {
                    id
                    storeId
                    sellerId
                    seller {
                        id
                        name
                    }
                    status
                }
            }
            totalItems
        }
    }
`);

export const productVariantIdsForPendingListingsDocument = graphql(`
    query ProductVariantIdsForPendingListings($productId: ID!, $options: ProductVariantListOptions) {
        product(id: $productId) {
            id
            variantList(options: $options) {
                items {
                    id
                }
                totalItems
            }
        }
    }
`);

export const pendingListingsForVariantsInStoreDocument = graphql(`
    query PendingListingsForVariantsInStore($options: ListingListOptions) {
        listings(options: $options) {
            items {
                id
                status
            }
            totalItems
        }
    }
`);

export const setProductsStoreListingDocument = graphql(`
    mutation SetProductsStoreListing($input: SetProductsStoreListingInput!) {
        setProductsStoreListing(input: $input) {
            productId
            storeId
            status
            implicit
        }
    }
`);

export const setProductVariantsStoreListingDocument = graphql(`
    mutation SetProductVariantsStoreListing($input: SetProductVariantsStoreListingInput!) {
        setProductVariantsStoreListing(input: $input) {
            productVariantId
            storeId
            status
            implicit
        }
    }
`);

export const setListingStatusDocument = graphql(`
    mutation SetListingStatus($id: ID!, $status: ListingStatus!) {
        setListingStatus(id: $id, status: $status) {
            id
            status
        }
    }
`);

export const setCollectionsStoreListingDocument = graphql(`
    mutation SetCollectionsStoreListing($input: SetCollectionsStoreListingInput!) {
        setCollectionsStoreListing(input: $input) {
            id
        }
    }
`);

export const assignStockLocationsToStoresDocument = graphql(`
    mutation AssignStockLocationsToStores($input: StockLocationsToStoresInput!) {
        assignStockLocationsToStores(input: $input) {
            id
        }
    }
`);

export const removeStockLocationsFromStoresDocument = graphql(`
    mutation RemoveStockLocationsFromStores($input: StockLocationsToStoresInput!) {
        removeStockLocationsFromStores(input: $input) {
            id
        }
    }
`);
