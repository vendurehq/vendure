import { graphql } from '@/vdb/graphql/graphql.js';

export const listingsListDocument = graphql(`
    query GetListings($options: ListingListOptions) {
        listings(options: $options) {
            items {
                id
                createdAt
                updatedAt
                productVariantId
                productVariant {
                    id
                    name
                    sku
                    productId
                    product {
                        id
                        owner {
                            sellerId
                        }
                    }
                }
                storeId
                store {
                    id
                    code
                }
                sellerId
                seller {
                    id
                    name
                }
                status
                stockLevels {
                    id
                    stockLocationId
                    stockOnHand
                    stockAllocated
                }
            }
            totalItems
        }
    }
`);

export const createListingDocument = graphql(`
    mutation CreateListing($input: CreateListingInput!) {
        createListing(input: $input) {
            id
            productVariantId
            storeId
            sellerId
            status
        }
    }
`);

/** The variants which a Seller can offer: its own, and the global ones of the marketplace. */
export const offerableVariantOptionsDocument = graphql(`
    query OfferableVariantOptions($options: ProductVariantListOptions) {
        offerableProductVariants(options: $options) {
            items {
                id
                name
                sku
            }
            totalItems
        }
    }
`);

export const listingStoresDocument = graphql(`
    query ListingStores {
        listingStores {
            id
            code
        }
    }
`);

export const listingStockLocationsDocument = graphql(`
    query ListingStockLocations {
        stockLocations(options: { take: 100 }) {
            items {
                id
                name
            }
        }
    }
`);

export const setListingStockDocument = graphql(`
    mutation SetListingStock($input: SetListingStockInput!) {
        setListingStock(input: $input) {
            id
            stockLevels {
                id
                stockLocationId
                stockOnHand
                stockAllocated
            }
        }
    }
`);
