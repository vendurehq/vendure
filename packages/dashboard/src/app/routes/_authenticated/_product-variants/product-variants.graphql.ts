import { assetFragment } from '@/vdb/graphql/fragments.js';
import { graphql } from '@/vdb/graphql/graphql.js';

export const productVariantListDocument = graphql(
    `
        query ProductVariantList($options: ProductVariantListOptions) {
            productVariants(options: $options) {
                items {
                    id
                    createdAt
                    updatedAt
                    featuredAsset {
                        ...Asset
                    }
                    name
                    sku
                    enabled
                    currencyCode
                    price
                    priceWithTax
                    purchasable {
                        isPurchasable
                        reason
                    }
                    product {
                        id
                        name
                        owner {
                            kind
                            storeId
                            sellerId
                        }
                    }
                    stockLevels {
                        id
                        stockOnHand
                        stockAllocated
                    }
                    customFields
                }
                totalItems
            }
        }
    `,
    [assetFragment],
);

export const productVariantPriceFragment = graphql(`
    fragment ProductVariantPrice on ProductVariantPrice {
        currencyCode
        price
    }
`);

export const productVariantDetailDocument = graphql(
    `
        query ProductVariantDetail($id: ID!) {
            productVariant(id: $id) {
                id
                createdAt
                updatedAt
                product {
                    id
                    name
                    owner {
                        kind
                        storeId
                        sellerId
                    }
                    optionGroups {
                        id
                        code
                        name
                        options {
                            id
                            code
                            name
                        }
                    }
                    variants {
                        id
                        name
                        sku
                        options {
                            id
                        }
                    }
                }
                enabled
                featuredAsset {
                    ...Asset
                }
                assets {
                    ...Asset
                }
                facetValues {
                    id
                    code
                    name
                    facet {
                        id
                        code
                        name
                    }
                }
                options {
                    id
                    name
                    code
                    group {
                        id
                        name
                        code
                    }
                }
                translations {
                    id
                    languageCode
                    name
                }
                name
                sku
                currencyCode
                taxCategory {
                    id
                    name
                    isDefault
                }
                price
                priceWithTax
                prices {
                    ...ProductVariantPrice
                }
                purchasable {
                    isPurchasable
                    reason
                }
                trackInventory
                tracksInventory
                outOfStockThreshold
                useGlobalOutOfStockThreshold
                stockReserved
                stockLevels {
                    id
                    stockOnHand
                    stockAllocated
                    trackInventory
                    tracksInventory
                    stockLocation {
                        id
                        name
                    }
                }
                customFields
            }
        }
    `,
    [assetFragment, productVariantPriceFragment],
);

export const productVariantChannelStockSettingsDocument = graphql(`
    query ProductVariantChannelStockSettings {
        activeChannel {
            id
            trackInventory
            outOfStockThreshold
        }
    }
`);

export const createProductOptionDocument = graphql(`
    mutation CreateProductVariantOption($input: CreateProductOptionInput!) {
        createProductOption(input: $input) {
            id
            code
            name
            groupId
        }
    }
`);

export const productOptionSlugForEntityDocument = graphql(`
    query ProductOptionSlugForEntity($input: SlugForEntityInput!) {
        slugForEntity(input: $input)
    }
`);

export const createProductVariantDocument = graphql(`
    mutation CreateProductVariant($input: [CreateProductVariantInput!]!) {
        createProductVariants(input: $input) {
            id
        }
    }
`);

export const updateProductVariantDocument = graphql(`
    mutation UpdateProductVariant($input: UpdateProductVariantInput!) {
        updateProductVariant(input: $input) {
            id
        }
    }
`);

export const deleteProductVariantDocument = graphql(`
    mutation DeleteProductVariant($id: ID!) {
        deleteProductVariant(id: $id) {
            result
            message
        }
    }
`);

export const deleteProductVariantsDocument = graphql(`
    mutation DeleteProductVariants($ids: [ID!]!) {
        deleteProductVariants(ids: $ids) {
            result
            message
        }
    }
`);

export const assignProductVariantsToChannelDocument = graphql(`
    mutation AssignProductVariantsToChannel($input: AssignProductVariantsToChannelInput!) {
        assignProductVariantsToChannel(input: $input) {
            id
        }
    }
`);

export const removeProductVariantsFromChannelDocument = graphql(`
    mutation RemoveProductVariantsFromChannel($input: RemoveProductVariantsFromChannelInput!) {
        removeProductVariantsFromChannel(input: $input) {
            id
        }
    }
`);

export const getProductVariantsWithFacetValuesByIdsDocument = graphql(`
    query GetProductVariantsWithFacetValuesByIds($ids: [String!]!) {
        productVariants(options: { filter: { id: { in: $ids } } }) {
            items {
                id
                name
                sku
                facetValues {
                    id
                    name
                    code
                    facet {
                        id
                        name
                        code
                    }
                }
            }
        }
    }
`);

export const updateProductVariantsDocument = graphql(`
    mutation UpdateProductVariants($input: [UpdateProductVariantInput!]!) {
        updateProductVariants(input: $input) {
            id
            name
            facetValues {
                id
                name
                code
            }
        }
    }
`);

export const stockLocationsQueryDocument = graphql(`
    query StockLocations {
        stockLocations(options: { take: 100 }) {
            items {
                id
                name
                description
            }
        }
    }
`);

export const searchPurchasableVariantIdsDocument = graphql(`
    query SearchPurchasableVariantIds($input: SearchInput!) {
        search(input: $input) {
            totalItems
            items {
                productVariantId
            }
        }
    }
`);
