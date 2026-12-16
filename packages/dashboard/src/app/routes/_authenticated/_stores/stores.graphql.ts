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
