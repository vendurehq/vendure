import { graphql } from './graphql.js';

// TODO(v4-channels P10-5): list Stores through the stores query once the Store Admin API lands; a Store has the id of its Channel until then.
export const scopeStoresDocument = graphql(`
    query ScopeStores($options: ChannelListOptions) {
        myChannels(options: $options) {
            items {
                id
                code
            }
            totalItems
        }
    }
`);

/**
 * The result of {@link scopeStoresDocument}. The Dashboard's generated schema types do not have
 * `myChannels` yet, so the result is typed here.
 */
export interface ScopeStoresResult {
    myChannels: { items: Array<{ id: string; code: string }>; totalItems: number };
}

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
