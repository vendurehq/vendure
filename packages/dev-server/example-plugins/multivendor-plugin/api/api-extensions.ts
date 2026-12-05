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
        "The variants which the Seller offers in the Store of the request. Their Listings are approved at once."
        productVariantIds: [ID!]
    }

    extend type Mutation {
        registerNewSeller(input: RegisterSellerInput!): Seller
    }
`;
