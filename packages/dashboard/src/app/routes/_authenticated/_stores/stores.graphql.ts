import { graphql } from '@/vdb/graphql/graphql.js';

export const storeItemFragment = graphql(`
    fragment StoreItem on Store {
        id
        createdAt
        updatedAt
        code
        defaultLanguageCode
        globalCatalog
        trackInventory
        outOfStockThreshold
        pool {
            id
            code
        }
        defaultMarket {
            id
            code
            currencyCode
        }
    }
`);

export const storeListQuery = graphql(
    `
        query StoreList($options: StoreListOptions) {
            stores(options: $options) {
                items {
                    ...StoreItem
                }
                totalItems
            }
        }
    `,
    [storeItemFragment],
);

// The server refuses `defaultSalesChannel` without ReadSettings or ReadSalesChannel in the Store,
// and an error on one row fails the whole list. Only a reader with one of them uses this list.
export const storeListWithSalesChannelQuery = graphql(
    `
        query StoreListWithSalesChannel($options: StoreListOptions) {
            stores(options: $options) {
                items {
                    ...StoreItem
                    defaultSalesChannel {
                        code
                    }
                }
                totalItems
            }
        }
    `,
    [storeItemFragment],
);

export const storeDetailDocument = graphql(
    `
        query StoreDetail($id: ID!) {
            store(id: $id) {
                ...StoreItem
                customFields
            }
        }
    `,
    [storeItemFragment],
);

// The first Market and the numbers, for the line that replaces both tables in a simple Store
export const storeSetupDocument = graphql(`
    query StoreSetup($id: ID!, $canReadSalesChannels: Boolean!) {
        store(id: $id) {
            markets(options: { take: 1 }) {
                items {
                    id
                    currencyCode
                    countries {
                        name
                    }
                }
                totalItems
            }
            salesChannels(options: { take: 1 }) @include(if: $canReadSalesChannels) {
                totalItems
            }
        }
    }
`);

export const storeMarketsQuery = graphql(`
    query StoreSettingsMarkets($storeId: ID!, $options: MarketListOptions) {
        markets(storeId: $storeId, options: $options) {
            items {
                id
                code
                currencyCode
                pricesIncludeTax
                taxCountryCode
                defaultTaxZone {
                    name
                }
                defaultShippingZone {
                    id
                }
                countries {
                    name
                }
            }
            totalItems
        }
    }
`);

// A channel editor can pick Markets of a covered Store without access to the
// full Market settings. No prices, countries or zones are needed for the picker.
export const salesChannelMarketOptionsQuery = graphql(`
    query ChannelMarketOptions($id: ID!, $options: MarketListOptions) {
        store(id: $id) {
            markets(options: $options) {
                items {
                    id
                    code
                }
                totalItems
            }
        }
    }
`);

// Keep channel access separate from Store and Market access. These connections
// need neither the channel token nor a separate default lookup for each row.
export const storeSalesChannelsQuery = graphql(`
    query StoreSettingsSalesChannels($storeId: ID!, $options: SalesChannelListOptions) {
        store(id: $storeId) {
            defaultSalesChannel {
                id
            }
        }
        salesChannels(storeId: $storeId, options: $options) {
            items {
                id
                code
                assortment
                defaultMarket {
                    id
                    code
                }
                allowedMarkets {
                    id
                    code
                }
            }
            totalItems
        }
    }
`);

export const createStoreDocument = graphql(`
    mutation CreateStore($input: CreateStoreInput!) {
        createStore(input: $input) {
            id
        }
    }
`);

export const updateStoreDocument = graphql(`
    mutation UpdateStore($input: UpdateStoreInput!) {
        updateStore(input: $input) {
            id
        }
    }
`);

export const deleteStoreDocument = graphql(`
    mutation DeleteStore($id: ID!) {
        deleteStore(id: $id) {
            result
            message
        }
    }
`);
