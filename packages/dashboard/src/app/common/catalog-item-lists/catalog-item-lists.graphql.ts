import { graphql } from '@/vdb/graphql/graphql.js';

export const catalogProductNamesDocument = graphql(`
    query CatalogProductNames($ids: [String!]!, $take: Int!) {
        products(options: { take: $take, filter: { id: { in: $ids } } }) {
            items {
                id
                name
            }
        }
    }
`);

export const catalogVariantNamesDocument = graphql(`
    query CatalogVariantNames($ids: [String!]!, $take: Int!) {
        productVariants(options: { take: $take, filter: { id: { in: $ids } } }) {
            items {
                id
                name
                sku
            }
        }
    }
`);

export const catalogProductOptionsDocument = graphql(`
    query CatalogProductOptions($options: ProductListOptions) {
        products(options: $options) {
            items {
                id
                name
            }
            totalItems
        }
    }
`);

export const catalogVariantOptionsDocument = graphql(`
    query CatalogVariantOptions($options: ProductVariantListOptions) {
        productVariants(options: $options) {
            items {
                id
                name
                sku
            }
            totalItems
        }
    }
`);
