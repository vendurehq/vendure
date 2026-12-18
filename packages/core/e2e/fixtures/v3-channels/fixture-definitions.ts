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

export const getFixtureDefaultMarketDocument = graphql(`
    query GetFixtureDefaultMarket {
        activeScope {
            market {
                defaultLanguageCode
                currencyCode
                pricesIncludeTax
                defaultTaxZone {
                    id
                }
                defaultShippingZone {
                    id
                }
            }
        }
    }
`);

export const assignFixtureStockLocationsToStoresDocument = graphql(`
    mutation AssignFixtureStockLocationsToStores($input: StockLocationsToStoresInput!) {
        assignStockLocationsToStores(input: $input) {
            id
        }
    }
`);

export const listFixtureCollectionsInStoresDocument = graphql(`
    mutation ListFixtureCollectionsInStores($input: SetCollectionsStoreListingInput!) {
        setCollectionsStoreListing(input: $input) {
            id
        }
    }
`);

export const createFixtureRoleDocument = graphql(`
    mutation CreateFixtureRole($input: CreateRoleInput!) {
        createRole(input: $input) {
            id
        }
    }
`);

export const createFixtureAdministratorDocument = graphql(`
    mutation CreateFixtureAdministrator($input: CreateAdministratorInput!) {
        createAdministrator(input: $input) {
            id
        }
    }
`);

export const setFixtureSettingsDocument = graphql(`
    mutation SetFixtureSettings($inputs: [SettingsStoreInput!]!) {
        setSettingsStoreValues(inputs: $inputs) {
            key
            result
            error
        }
    }
`);

export const createFixtureCustomerDocument = graphql(`
    mutation CreateFixtureCustomer($input: CreateCustomerInput!, $password: String) {
        createCustomer(input: $input, password: $password) {
            ... on Customer {
                id
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

export const createFixtureCustomerGroupDocument = graphql(`
    mutation CreateFixtureCustomerGroup($input: CreateCustomerGroupInput!) {
        createCustomerGroup(input: $input) {
            id
        }
    }
`);

export const createFixtureCollectionDocument = graphql(`
    mutation CreateFixtureCollection($input: CreateCollectionInput!) {
        createCollection(input: $input) {
            id
        }
    }
`);

export const createFixturePromotionDocument = graphql(`
    mutation CreateFixturePromotion($input: CreatePromotionInput!) {
        createPromotion(input: $input) {
            ... on Promotion {
                id
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

export const createFixtureShippingMethodDocument = graphql(`
    mutation CreateFixtureShippingMethod($input: CreateShippingMethodInput!) {
        createShippingMethod(input: $input) {
            id
        }
    }
`);

export const updateFixtureVariantPricesDocument = graphql(`
    mutation UpdateFixtureVariantPrices($input: [UpdateProductVariantInput!]!) {
        updateProductVariants(input: $input) {
            id
        }
    }
`);

export const createFixtureStockLocationDocument = graphql(`
    mutation CreateFixtureStockLocation($input: CreateStockLocationInput!) {
        createStockLocation(input: $input) {
            id
        }
    }
`);

export const getFixtureMeScopesDocument = graphql(`
    query GetFixtureMeScopes {
        me {
            identifier
            scopes {
                global
                stores {
                    storeId
                    permissions
                }
            }
        }
    }
`);

export const fixtureLoginDocument = graphql(`
    mutation FixtureLogin($username: String!, $password: String!) {
        login(username: $username, password: $password) {
            ... on CurrentUser {
                id
                identifier
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);
