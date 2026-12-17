import { graphql } from '@/vdb/graphql/graphql.js';

import { buyerPriceResultFragment } from '../../../_product-variants/components/market-price/market-price.graphql.js';

/**
 * The rows of the price editor: the variants with their entries. `$entries` names the lists the
 * editor reads, so a variant with entries in many other lists does not fill its page with them.
 */
export const priceEditorVariantsDocument = graphql(`
    query PriceEditorVariants($options: ProductVariantListOptions, $entries: PriceListEntryListOptions) {
        productVariants(options: $options) {
            totalItems
            items {
                id
                name
                sku
                storeIds
                priceListEntries(options: $entries) {
                    totalItems
                    items {
                        id
                        updatedAt
                        type
                        price
                        percentage
                        minQuantity
                        priceListId
                    }
                }
            }
        }
    }
`);

/** The ids of the variants a filter or a search finds, one page of them. */
export const priceEditorVariantIdsDocument = graphql(`
    query PriceEditorVariantIds($options: ProductVariantListOptions) {
        productVariants(options: $options) {
            totalItems
            items {
                id
            }
        }
    }
`);

/** One page of the variants that a price list has entries for. */
export const priceEditorListVariantsDocument = graphql(`
    query PriceEditorListVariants($priceListId: ID!, $options: PriceListEntryListOptions) {
        priceListEntries(priceListId: $priceListId, options: $options) {
            totalItems
            items {
                id
                productVariantId
            }
        }
    }
`);

/**
 * The Stores and Markets that the column headers name. One page of 100 of each: a list reaches
 * further when either is cut, and its header says the reach is not fully loaded.
 */
export const priceEditorStoresDocument = graphql(`
    query PriceEditorStores {
        stores(options: { take: 100 }) {
            totalItems
            items {
                id
                code
                markets(options: { take: 100, sort: { code: ASC } }) {
                    totalItems
                    items {
                        id
                        code
                        currencyCode
                        pricesIncludeTax
                    }
                }
            }
        }
    }
`);

/** Checks one part of a save as the save would, and writes nothing. */
export const validatePriceEditorChangesDocument = graphql(`
    query ValidatePriceEditorChanges($input: PriceListEntryChangesInput!) {
        validatePriceListEntryChanges(input: $input) {
            valid
            failures {
                kind
                index
                code
                message
            }
        }
    }
`);

/** What buyers pay now and with the changes, for the selections of one review request. */
export const priceEditorPreviewDocument = graphql(
    `
        query PriceEditorPreview($input: BuyerPricePreviewInput!) {
            previewBuyerPrices(input: $input) {
                productVariantId
                storeId
                marketId
                quantity
                currencyCode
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
