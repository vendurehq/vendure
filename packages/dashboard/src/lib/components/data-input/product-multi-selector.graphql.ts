import { graphql } from '@/vdb/graphql/graphql.js';

export const searchProductsDocument = graphql(`
    query SearchProducts($input: SearchInput!) {
        search(input: $input) {
            totalItems
            items {
                enabled
                productId
                productName
                slug
                storeIds
                productAsset {
                    id
                    preview
                }
                productVariantId
                productVariantName
                productVariantAsset {
                    id
                    preview
                }
                sku
            }
            facetValues {
                count
                facetValue {
                    id
                    name
                    facet {
                        id
                        name
                    }
                }
            }
        }
    }
`);

// Fetch the currently-selected items by ID so the dialog can show all of them,
// even those not present in the (capped) search results. See #4832.
export const productsByIdsDocument = graphql(`
    query ProductsByIds($ids: [String!]!, $take: Int!) {
        products(options: { take: $take, filter: { id: { in: $ids } } }) {
            items {
                id
                name
                slug
                featuredAsset {
                    id
                    preview
                }
            }
        }
    }
`);

export const variantsByIdsDocument = graphql(`
    query ProductVariantsByIds($ids: [String!]!, $take: Int!) {
        productVariants(options: { take: $take, filter: { id: { in: $ids } } }) {
            items {
                id
                name
                sku
                featuredAsset {
                    id
                    preview
                }
            }
        }
    }
`);
