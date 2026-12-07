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
                excludedProductIds
                excludedVariantIds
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

export const addMarketExclusionsDocument = graphql(`
    mutation AddMarketExclusions($input: MarketExclusionsInput!) {
        addMarketExclusions(input: $input) {
            id
            excludedProductIds
            excludedVariantIds
        }
    }
`);

export const removeMarketExclusionsDocument = graphql(`
    mutation RemoveMarketExclusions($input: MarketExclusionsInput!) {
        removeMarketExclusions(input: $input) {
            id
            excludedProductIds
            excludedVariantIds
        }
    }
`);
