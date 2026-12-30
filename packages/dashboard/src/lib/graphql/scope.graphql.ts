import { graphql } from './graphql.js';

/**
 * The fields of a Market which pages read for prices, currencies and languages.
 */
export const scopeMarketFragment = graphql(`
    fragment ScopeMarket on Market {
        id
        code
        currencyCode
        defaultLanguageCode
        availableLanguageCodes
        pricesIncludeTax
        defaultTaxZone {
            id
        }
    }
`);

export const scopeStoreFragment = graphql(
    `
        fragment ScopeStore on Store {
            id
            code
            defaultLanguageCode
            trackInventory
            outOfStockThreshold
            defaultMarket {
                ...ScopeMarket
            }
        }
    `,
    [scopeMarketFragment],
);

export const scopeSellerFragment = graphql(`
    fragment ScopeSeller on Seller {
        id
        name
    }
`);

export const activeScopeDocument = graphql(
    `
        query ActiveScope {
            activeScope {
                isGlobal
                store {
                    ...ScopeStore
                }
                market {
                    ...ScopeMarket
                }
                seller {
                    ...ScopeSeller
                }
            }
        }
    `,
    [scopeStoreFragment, scopeMarketFragment, scopeSellerFragment],
);

/**
 * How much of the shop the administrator sees in the active scope. A number is also 0 when they may
 * not count the records.
 */
export const scopeSummaryDocument = graphql(`
    query ScopeSummary {
        scopeSummary {
            storeCount
            marketCount
            salesChannelCount
            sellerCount
            priceListCount
        }
    }
`);

export const scopeStoresDocument = graphql(
    `
        query ScopeStores($options: StoreListOptions) {
            stores(options: $options) {
                items {
                    ...ScopeStore
                }
                totalItems
            }
        }
    `,
    [scopeStoreFragment],
);

/**
 * Stores with their id and code only, for the scope pickers and scope labels, which list or name
 * many Stores.
 */
export const scopeStoreOptionsDocument = graphql(`
    query ScopeStoreOptions($options: StoreListOptions) {
        stores(options: $options) {
            items {
                id
                code
            }
            totalItems
        }
    }
`);

export const scopeSellersDocument = graphql(
    `
        query ScopeSellers($options: SellerListOptions) {
            sellers(options: $options) {
                items {
                    ...ScopeSeller
                }
                totalItems
            }
        }
    `,
    [scopeSellerFragment],
);

export const storeMarketsDocument = graphql(
    `
        query StoreMarkets($id: ID!, $options: MarketListOptions) {
            store(id: $id) {
                id
                markets(options: $options) {
                    items {
                        ...ScopeMarket
                    }
                    totalItems
                }
            }
        }
    `,
    [scopeMarketFragment],
);
