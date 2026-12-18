import gql from 'graphql-tag';

export const shopApiExtensions = gql`
    input CreateSellerInput {
        firstName: String!
        lastName: String!
        emailAddress: String!
        password: String!
    }

    input RegisterSellerInput {
        shopName: String!
        seller: CreateSellerInput!
        "The variants which the Seller offers in the Store of the request, as PENDING Listings for the Store to approve."
        productVariantIds: [ID!]
    }

    extend type Mutation {
        registerNewSeller(input: RegisterSellerInput!): Seller
    }
`;
