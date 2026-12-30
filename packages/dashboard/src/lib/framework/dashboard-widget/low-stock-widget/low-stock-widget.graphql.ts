import { graphql } from '@/vdb/graphql/graphql.js';

export const lowStockVariantsQuery = graphql(`
    query GetLowStockVariants($options: ProductVariantListOptions) {
        productVariants(options: $options) {
            totalItems
            items {
                id
                name
                sku
                stockOnHand
                stockAllocated
            }
        }
    }
`);

/** The offers of a Seller, whose stock is not that of the variant: see `Listing.stockLevels`. */
export const lowStockListingsQuery = graphql(`
    query GetLowStockListings($options: ListingListOptions) {
        listings(options: $options) {
            items {
                id
                productVariant {
                    id
                    name
                    sku
                }
                stockLevels {
                    id
                    stockOnHand
                    stockAllocated
                }
            }
        }
    }
`);
