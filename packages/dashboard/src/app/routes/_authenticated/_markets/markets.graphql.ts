import { graphql } from '@/vdb/graphql/graphql.js';

export const marketItemFragment = graphql(`
    fragment MarketItem on Market {
        id
        createdAt
        updatedAt
        storeId
        code
        isDefault
        currencyCode
        defaultLanguageCode
        availableLanguageCodes
        pricesIncludeTax
        taxCountryCode
        defaultTaxZone {
            id
            name
        }
        defaultShippingZone {
            id
            name
        }
    }
`);

export const marketListQuery = graphql(
    `
        query MarketList($storeId: ID, $options: MarketListOptions) {
            markets(storeId: $storeId, options: $options) {
                items {
                    ...MarketItem
                }
                totalItems
            }
        }
    `,
    [marketItemFragment],
);

export const marketDetailDocument = graphql(
    `
        query MarketDetail($id: ID!) {
            market(id: $id) {
                ...MarketItem
                countries {
                    id
                    name
                }
                stockLocations {
                    id
                    name
                }
                assortmentProductIds
                assortmentVariantIds
                customFields
            }
        }
    `,
    [marketItemFragment],
);

export const createMarketDocument = graphql(`
    mutation CreateMarket($input: CreateMarketInput!) {
        createMarket(input: $input) {
            id
        }
    }
`);

export const updateMarketDocument = graphql(`
    mutation UpdateMarket($input: UpdateMarketInput!) {
        updateMarket(input: $input) {
            id
        }
    }
`);

export const deleteMarketDocument = graphql(`
    mutation DeleteMarket($id: ID!) {
        deleteMarket(id: $id) {
            result
            message
        }
    }
`);

export const addToMarketAssortmentDocument = graphql(`
    mutation AddToMarketAssortment($input: MarketAssortmentInput!) {
        addToMarketAssortment(input: $input) {
            id
            assortmentProductIds
            assortmentVariantIds
        }
    }
`);

export const removeFromMarketAssortmentDocument = graphql(`
    mutation RemoveFromMarketAssortment($input: MarketAssortmentInput!) {
        removeFromMarketAssortment(input: $input) {
            id
            assortmentProductIds
            assortmentVariantIds
        }
    }
`);

export const missingPricesDocument = graphql(`
    query StoreReadinessMissingPrices($marketId: ID!, $options: StoreReadinessMissingPricesOptions) {
        storeReadinessMissingPrices(marketId: $marketId, options: $options) {
            storeId
            marketId
            marketCode
            currencyCode
            totalItems
            items {
                id
                name
                sku
                product {
                    id
                    name
                }
            }
        }
    }
`);

export const missingPricesSalesChannelsDocument = graphql(`
    query MissingPricesSalesChannels($storeId: ID!) {
        salesChannels(storeId: $storeId, options: { take: 100 }) {
            items {
                id
                code
                defaultMarket {
                    id
                }
                allowedMarkets {
                    id
                }
            }
        }
    }
`);

export const missingPricesPreviewDocument = graphql(`
    query MissingPricesBuyerPreview($input: BuyerPricePreviewInput!) {
        previewBuyerPrices(input: $input) {
            productVariantId
            current {
                status
                reason
                price
                estimatedPriceWithTax
                taxStatus
            }
        }
    }
`);
