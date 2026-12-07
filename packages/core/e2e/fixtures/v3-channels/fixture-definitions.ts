import { graphql } from '../../graphql/graphql-admin';

export const getFixtureProductsDocument = graphql(`
    query GetFixtureProducts {
        products {
            items {
                id
                slug
                facetValues {
                    id
                }
                variants {
                    id
                    priceWithTax
                }
            }
        }
    }
`);

export const getFixtureZonesDocument = graphql(`
    query GetFixtureZones {
        zones {
            items {
                id
                name
            }
        }
    }
`);

export const createPaymentMethodDocument = graphql(`
    mutation CreateFixturePaymentMethod($input: CreatePaymentMethodInput!) {
        createPaymentMethod(input: $input) {
            id
        }
    }
`);

export const getPaymentMethodsDocument = graphql(`
    query GetFixturePaymentMethods {
        paymentMethods {
            items {
                id
                code
            }
        }
    }
`);

export const assignPaymentMethodsDocument = graphql(`
    mutation AssignFixturePaymentMethods($input: AssignPaymentMethodsToChannelInput!) {
        assignPaymentMethodsToChannel(input: $input) {
            id
        }
    }
`);

export const createFixtureApiKeyDocument = graphql(`
    mutation CreateFixtureApiKey($input: CreateApiKeyInput!) {
        createApiKey(input: $input) {
            apiKey
            entityId
        }
    }
`);

export const getFixtureFacetsDocument = graphql(`
    query GetFixtureFacets {
        facets {
            items {
                id
                values {
                    id
                }
            }
        }
    }
`);

export const createFixtureCustomerPoolDocument = graphql(`
    mutation CreateFixtureCustomerPool($code: String!) {
        createCustomerPool(input: { code: $code }) {
            id
        }
    }
`);

export const assignFixtureShippingMethodsDocument = graphql(`
    mutation AssignFixtureShippingMethods($input: AssignShippingMethodsToChannelInput!) {
        assignShippingMethodsToChannel(input: $input) {
            id
        }
    }
`);
