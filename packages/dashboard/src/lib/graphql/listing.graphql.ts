import { graphql } from './graphql.js';

/**
 * @description
 * Mutation to set the status of a Seller's Listing (`APPROVED` or `PAUSED`).
 *
 * @docsCategory graphql
 * @since 4.0.0
 */
export const setListingStatusDocument = graphql(`
    mutation SetListingStatus($id: ID!, $status: ListingStatus!) {
        setListingStatus(id: $id, status: $status) {
            id
            status
            updatedAt
        }
    }
`);
