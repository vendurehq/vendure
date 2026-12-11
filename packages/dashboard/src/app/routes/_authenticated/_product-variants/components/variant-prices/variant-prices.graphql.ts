import { graphql } from '@/vdb/graphql/graphql.js';

/**
 * Every price list and every Market of every Store: what a price row needs to say which list holds
 * a Market's base price, and which other lists reach the Market.
 */
export const priceCatalogDocument = graphql(`
    query PriceCatalog {
        priceLists(options: { take: 500 }) {
            items {
                id
                name
                code
                currencyCode
                marketIds
                pricesIncludeTax
                priority
                enabled
                isBase
                percentageAdjustment
                validFrom
                validUntil
                owner {
                    kind
                    storeId
                    sellerId
                }
                targets {
                    type
                    targetId
                }
            }
            totalItems
        }
        stores(options: { take: 200 }) {
            items {
                id
                code
                markets(options: { take: 200 }) {
                    items {
                        id
                        code
                        currencyCode
                        storeId
                        pricesIncludeTax
                    }
                }
            }
        }
    }
`);

const priceEntryFragment = graphql(`
    fragment VariantPriceEntry on PriceListEntry {
        id
        type
        price
        percentage
        minQuantity
        priceListId
    }
`);

/** The entries of one variant in every list, and whether its Product is global. */
export const variantPriceEntriesDocument = graphql(
    `
        query VariantPriceEntries($id: ID!) {
            productVariant(id: $id) {
                id
                product {
                    id
                    owner {
                        kind
                    }
                }
                priceListEntries(options: { take: 500 }) {
                    items {
                        ...VariantPriceEntry
                    }
                }
            }
        }
    `,
    [priceEntryFragment],
);

/** The entries of every variant of a Product, for the price grid of the Product page. */
export const productPriceEntriesDocument = graphql(
    `
        query ProductPriceEntries($id: ID!) {
            product(id: $id) {
                id
                owner {
                    kind
                }
                variants {
                    id
                    name
                    sku
                    priceListEntries(options: { take: 500 }) {
                        items {
                            ...VariantPriceEntry
                        }
                    }
                }
            }
        }
    `,
    [priceEntryFragment],
);

/** Whether a variant can be bought, read in one Store and Market through the request headers. */
export const variantPurchasableDocument = graphql(`
    query VariantPurchasableInMarket($id: ID!) {
        productVariant(id: $id) {
            id
            purchasable {
                isPurchasable
                reason
            }
        }
    }
`);

/** The stock of a variant as one Store counts it, read through the Store header. */
export const variantStoreStockDocument = graphql(`
    query VariantStockInStore($id: ID!) {
        productVariant(id: $id) {
            id
            stockOnHand
            stockAllocated
            tracksInventory
        }
    }
`);
