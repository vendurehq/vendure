import { graphql } from '@/vdb/graphql/graphql.js';

/**
 * Everything the variant's price editor shows: the variant's entries in every list, every list
 * (so a list without an entry can offer "Add price"), and the Markets and Stores the lists reach.
 */
export const variantPricesDocument = graphql(`
    query VariantPrices($id: ID!) {
        productVariant(id: $id) {
            id
            priceListEntries(options: { take: 200 }) {
                items {
                    id
                    type
                    price
                    percentage
                    minQuantity
                    priceListId
                }
                totalItems
            }
        }
        priceLists(options: { take: 200 }) {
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
