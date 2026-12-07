import { graphql } from './graphql.js';

export const scopeStoresDocument = graphql(`
    query ScopeStores($options: StoreListOptions) {
        stores(options: $options) {
            items {
                id
                code
            }
            totalItems
        }
    }
`);

export const scopeSellersDocument = graphql(`
    query ScopeSellers($options: SellerListOptions) {
        sellers(options: $options) {
            items {
                id
                name
            }
            totalItems
        }
    }
`);
