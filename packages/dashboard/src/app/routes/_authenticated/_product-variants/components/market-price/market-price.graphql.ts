import { graphql } from '@/vdb/graphql/graphql.js';

import { priceListFragment } from '../../../_price-lists/price-lists.graphql.js';

// The Markets of one Store, with the countries a Market price reaches.
export const marketPriceMarketsDocument = graphql(`
    query MarketPriceMarkets($storeId: ID!) {
        markets(storeId: $storeId, options: { take: 100, sort: { code: ASC } }) {
            totalItems
            items {
                id
                code
                isDefault
                currencyCode
                pricesIncludeTax
                taxCountryCode
                countries {
                    id
                    code
                    name
                    enabled
                }
            }
        }
    }
`);

// The sales channels a buyer price preview can use. A separate read: a role without access to
// sales channels can still set the price, without the estimate.
export const marketPriceChannelsDocument = graphql(`
    query MarketPriceChannels($storeId: ID!) {
        salesChannels(storeId: $storeId, options: { take: 100, sort: { code: ASC } }) {
            totalItems
            items {
                id
                code
                isDefault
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

export const marketPriceListsDocument = graphql(
    `
        query MarketPriceLists($options: PriceListListOptions) {
            priceLists(options: $options) {
                items {
                    ...PriceListFields
                }
            }
        }
    `,
    [priceListFragment],
);

export const marketPriceEntryDocument = graphql(`
    query MarketPriceEntry($priceListId: ID!, $options: PriceListEntryListOptions) {
        priceListEntries(priceListId: $priceListId, options: $options) {
            items {
                id
                updatedAt
                type
                price
                percentage
                minQuantity
            }
        }
    }
`);

export const buyerPriceResultFragment = graphql(`
    fragment BuyerPriceResult on BuyerPricePreviewResult {
        status
        isPurchasable
        reason
        source
        priceListId
        minQuantity
        amount
        pricesIncludeTax
        price
        taxStatus
        taxCountryCode
        includedTaxRate
        applicableTaxRate
        estimatedPriceWithTax
    }
`);

export const marketPricePreviewDocument = graphql(
    `
        query MarketPricePreview($input: BuyerPricePreviewInput!) {
            previewBuyerPrices(input: $input) {
                marketId
                quantity
                currencyCode
                destinationCountryCode
                current {
                    ...BuyerPriceResult
                }
                proposed {
                    ...BuyerPriceResult
                }
            }
        }
    `,
    [buyerPriceResultFragment],
);

export const saveMarketPriceDocument = graphql(`
    mutation SaveMarketPrice($input: PriceListEntryChangesInput!) {
        savePriceListEntryChanges(input: $input) {
            saved
            entries {
                id
                priceListId
                price
            }
            failures {
                kind
                index
                priceListId
                code
                message
            }
        }
    }
`);

export const createMarketPriceListDocument = graphql(
    `
        mutation CreateMarketPriceList($input: CreatePriceListInput!) {
            createPriceList(input: $input) {
                ...PriceListFields
            }
        }
    `,
    [priceListFragment],
);
