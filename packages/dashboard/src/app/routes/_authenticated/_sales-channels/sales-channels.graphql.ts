import { graphql } from '@/vdb/graphql/graphql.js';

export const salesChannelItemFragment = graphql(`
    fragment SalesChannelItem on SalesChannel {
        id
        createdAt
        updatedAt
        storeId
        code
        token
        isDefault
        assortment
        defaultMarket {
            id
            code
        }
    }
`);

export const salesChannelListQuery = graphql(
    `
        query SalesChannelList($allStores: Boolean, $options: SalesChannelListOptions) {
            salesChannels(allStores: $allStores, options: $options) {
                items {
                    ...SalesChannelItem
                }
                totalItems
            }
        }
    `,
    [salesChannelItemFragment],
);

export const salesChannelTotalsOfStoresDocument = graphql(`
    query SalesChannelTotalsOfStores($stores: StoreListOptions, $salesChannels: SalesChannelListOptions) {
        stores(options: $stores) {
            items {
                id
                salesChannels(options: $salesChannels) {
                    totalItems
                }
            }
        }
    }
`);

export const salesChannelDetailDocument = graphql(
    `
        query SalesChannelDetail($id: ID!) {
            salesChannel(id: $id) {
                ...SalesChannelItem
                allowedMarkets {
                    id
                    code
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
    [salesChannelItemFragment],
);

export const createSalesChannelDocument = graphql(`
    mutation CreateSalesChannel($input: CreateSalesChannelInput!) {
        createSalesChannel(input: $input) {
            id
        }
    }
`);

export const updateSalesChannelDocument = graphql(`
    mutation UpdateSalesChannel($input: UpdateSalesChannelInput!) {
        updateSalesChannel(input: $input) {
            id
        }
    }
`);

export const deleteSalesChannelDocument = graphql(`
    mutation DeleteSalesChannel($id: ID!) {
        deleteSalesChannel(id: $id) {
            result
            message
        }
    }
`);

export const addToSalesChannelAssortmentDocument = graphql(`
    mutation AddToSalesChannelAssortment($input: SalesChannelAssortmentInput!) {
        addToSalesChannelAssortment(input: $input) {
            id
            assortmentProductIds
            assortmentVariantIds
        }
    }
`);

export const removeFromSalesChannelAssortmentDocument = graphql(`
    mutation RemoveFromSalesChannelAssortment($input: SalesChannelAssortmentInput!) {
        removeFromSalesChannelAssortment(input: $input) {
            id
            assortmentProductIds
            assortmentVariantIds
        }
    }
`);
