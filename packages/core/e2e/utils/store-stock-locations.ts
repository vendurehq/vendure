import { SimpleGraphQLClient } from '@vendure/testing';

import { graphql } from '../graphql/graphql-admin';

export const assignStockLocationsToStoresDocument = graphql(`
    mutation TestAssignStockLocationsToStores($input: StockLocationsToStoresInput!) {
        assignStockLocationsToStores(input: $input) {
            id
            name
        }
    }
`);

export const removeStockLocationsFromStoresDocument = graphql(`
    mutation TestRemoveStockLocationsFromStores($input: StockLocationsToStoresInput!) {
        removeStockLocationsFromStores(input: $input) {
            id
            name
        }
    }
`);

/** Lets the Stores use the StockLocations, which another Store owns. */
export async function assignStockLocationsToStores(
    client: SimpleGraphQLClient,
    stockLocationIds: string[],
    storeIds: string[],
) {
    const { assignStockLocationsToStores: locations } = await client.query(
        assignStockLocationsToStoresDocument,
        { input: { stockLocationIds, storeIds } },
    );
    return locations;
}

export async function removeStockLocationsFromStores(
    client: SimpleGraphQLClient,
    stockLocationIds: string[],
    storeIds: string[],
) {
    const { removeStockLocationsFromStores: locations } = await client.query(
        removeStockLocationsFromStoresDocument,
        { input: { stockLocationIds, storeIds } },
    );
    return locations;
}
