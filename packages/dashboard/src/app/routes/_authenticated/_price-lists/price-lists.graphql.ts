import { graphql } from '@/vdb/graphql/graphql.js';

export const priceListFragment = graphql(`
    fragment PriceListFields on PriceList {
        id
        createdAt
        updatedAt
        name
        code
        currencyCode
        marketIds
        pricesIncludeTax
        priority
        validFrom
        validUntil
        enabled
        isBase
        percentageAdjustment
        owner {
            kind
            storeId
            sellerId
        }
        targets {
            type
            targetId
        }
        customFields
    }
`);

export const priceListListDocument = graphql(
    `
        query PriceListList($options: PriceListListOptions) {
            priceLists(options: $options) {
                items {
                    ...PriceListFields
                }
                totalItems
            }
        }
    `,
    [priceListFragment],
);

export const priceListDetailDocument = graphql(
    `
        query PriceListDetail($id: ID!) {
            priceList(id: $id) {
                ...PriceListFields
            }
        }
    `,
    [priceListFragment],
);

export const createPriceListDocument = graphql(`
    mutation CreatePriceList($input: CreatePriceListInput!) {
        createPriceList(input: $input) {
            id
        }
    }
`);

export const updatePriceListDocument = graphql(`
    mutation UpdatePriceList($input: UpdatePriceListInput!) {
        updatePriceList(input: $input) {
            id
        }
    }
`);

export const deletePriceListsDocument = graphql(`
    mutation DeletePriceLists($ids: [ID!]!) {
        deletePriceLists(ids: $ids) {
            result
            message
        }
    }
`);

export const priceListEntriesDocument = graphql(`
    query PriceListEntries($priceListId: ID!, $options: PriceListEntryListOptions) {
        priceListEntries(priceListId: $priceListId, options: $options) {
            items {
                id
                createdAt
                updatedAt
                productVariantId
                productVariant {
                    id
                    name
                    sku
                }
                type
                price
                percentage
                minQuantity
            }
            totalItems
        }
    }
`);

export const upsertPriceListEntriesDocument = graphql(`
    mutation UpsertPriceListEntries($priceListId: ID!, $entries: [CreatePriceListEntryInput!]!) {
        upsertPriceListEntries(priceListId: $priceListId, entries: $entries) {
            id
        }
    }
`);

/**
 * Saves changes to entries of one or more lists in one transaction: every change, or none. Each
 * change states the entry it was based on, and nothing is saved if that entry changed since.
 */
export const savePriceListEntryChangesDocument = graphql(`
    mutation SavePriceListEntryChanges($input: PriceListEntryChangesInput!) {
        savePriceListEntryChanges(input: $input) {
            saved
            entries {
                id
                updatedAt
                type
                price
                percentage
            }
            failures {
                kind
                index
                code
                message
            }
        }
    }
`);

export const deletePriceListEntriesDocument = graphql(`
    mutation DeletePriceListEntries($priceListId: ID!, $ids: [ID!]!) {
        deletePriceListEntries(priceListId: $priceListId, ids: $ids) {
            result
            message
        }
    }
`);

/**
 * The Markets a list can name: those of the owner Store, those of the Stores the owner Seller sells
 * in, or the context's Markets for a global owner.
 */
/** The currencies of the Markets of every Store the context reads, for a shared list. */
export const priceListCurrencyCodesDocument = graphql(`
    query PriceListCurrencyCodes {
        marketCurrencyCodes
    }
`);

export const priceListMarketsDocument = graphql(`
    query PriceListMarkets($storeId: ID, $sellerId: ID, $options: MarketListOptions) {
        markets(storeId: $storeId, sellerId: $sellerId, options: $options) {
            items {
                id
                code
                currencyCode
                storeId
            }
            totalItems
        }
    }
`);

export const priceListSalesChannelsDocument = graphql(`
    query PriceListSalesChannels($options: SalesChannelListOptions) {
        salesChannels(options: $options) {
            items {
                id
                code
            }
            totalItems
        }
    }
`);
