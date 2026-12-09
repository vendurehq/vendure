import { graphql } from '@/vdb/graphql/graphql.js';

export const customerPoolItemFragment = graphql(`
    fragment CustomerPoolItem on CustomerPool {
        id
        createdAt
        updatedAt
        code
    }
`);

export const customerPoolListQuery = graphql(
    `
        query CustomerPoolList($options: CustomerPoolListOptions) {
            customerPools(options: $options) {
                items {
                    ...CustomerPoolItem
                }
                totalItems
            }
        }
    `,
    [customerPoolItemFragment],
);

export const customerPoolDetailDocument = graphql(
    `
        query CustomerPoolDetail($id: ID!) {
            customerPool(id: $id) {
                ...CustomerPoolItem
            }
        }
    `,
    [customerPoolItemFragment],
);

export const createCustomerPoolDocument = graphql(`
    mutation CreateCustomerPool($input: CreateCustomerPoolInput!) {
        createCustomerPool(input: $input) {
            id
        }
    }
`);

export const updateCustomerPoolDocument = graphql(`
    mutation UpdateCustomerPool($input: UpdateCustomerPoolInput!) {
        updateCustomerPool(input: $input) {
            id
        }
    }
`);

export const deleteCustomerPoolDocument = graphql(`
    mutation DeleteCustomerPool($id: ID!) {
        deleteCustomerPool(id: $id) {
            result
            message
        }
    }
`);

export const customerPoolStoresDocument = graphql(`
    query CustomerPoolStores($options: StoreListOptions) {
        stores(options: $options) {
            items {
                id
                code
                pool {
                    id
                }
            }
            totalItems
        }
    }
`);
