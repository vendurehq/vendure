import gql from 'graphql-tag';

export const stockStatusExtension = gql`
    extend type SearchResult {
        "Whether the default offer has saleable stock in the Market. Null without a Market."
        inStock: Boolean
    }

    extend input SearchInput {
        inStock: Boolean
    }
`;
