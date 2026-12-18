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
                }
                storeId
                sellerId
                seller {
                    id
                    name
                }
                status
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
