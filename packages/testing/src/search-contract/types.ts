import { SimpleGraphQLClient } from '../simple-graphql-client';

/**
 * @description
 * What the search contract cases need from the test environment. The clients are those of
 * {@link createTestEnvironment}, with the admin client logged in as a SuperAdmin. The search
 * plugin under test must be in the server's config.
 *
 * @docsCategory testing
 * @docsPage Search plugin contract
 * @since 4.0.0
 */
export interface SearchContractEnvironment {
    adminClient: SimpleGraphQLClient;
    shopClient: SimpleGraphQLClient;
    /**
     * Resolves once the search plugin has indexed every change made so far. For a plugin that
     * indexes through the job queue, this waits until the queue is empty, for example with
     * {@link awaitRunningJobs}.
     */
    awaitIndexed: () => Promise<void>;
    /**
     * Makes the Shop client a buyer who may see only the given ProductVariants, through the
     * server's buyer visibility: for example a logged-in Customer whom a BuyerVisibilityStrategy
     * gives one visibility key, with the variants in its membership table. An external engine's
     * runner uses its own keys, so that the case tests how the engine filters by them. Resolves
     * to a function which ends the restriction, after which the Shop client is a guest who sees
     * everything again.
     */
    restrictShopBuyer: (variantIds: string[]) => Promise<() => Promise<void>>;
}

/**
 * @description
 * One Store of the {@link SearchContractFixture}.
 *
 * @docsCategory testing
 * @docsPage Search plugin contract
 * @since 4.0.0
 */
export interface SearchContractStore {
    storeId: string;
    /** The token of the Store's default SalesChannel */
    token: string;
}

/**
 * @description
 * A Market of the {@link SearchContractFixture}.
 *
 * @docsCategory testing
 * @docsPage Search plugin contract
 * @since 4.0.0
 */
export interface SearchContractMarket {
    id: string;
    code: string;
    currencyCode: string;
}

/**
 * @description
 * The ids of a Product of the {@link SearchContractFixture}, and of its variants by SKU.
 *
 * @docsCategory testing
 * @docsPage Search plugin contract
 * @since 4.0.0
 */
export interface SearchContractProduct {
    productId: string;
    variantIds: Record<string, string>;
}

/**
 * @description
 * The catalogue that {@link setUpSearchContractFixture} creates. The cases know its shape; see
 * {@link SEARCH_CONTRACT_CATALOG} for the products, prices and facet values.
 *
 * @docsCategory testing
 * @docsPage Search plugin contract
 * @since 4.0.0
 */
export interface SearchContractFixture {
    /** Sells the shared catalogue in two Markets: USD (default) and GBP */
    storeA: SearchContractStore;
    /** Sells the shared catalogue in USD, and a product it owns */
    storeB: SearchContractStore;
    /** Sells nothing itself: its catalog is the Seller's offer of the Lamp */
    storeC: SearchContractStore;
    marketsA: { usd: SearchContractMarket; gbp: SearchContractMarket };
    marketB: SearchContractMarket;
    /** A SalesChannel of Store A with an ONLY assortment: the Kettle and the Mug */
    onlyChannelA: { id: string; token: string };
    /** A SalesChannel of Store A with an ALL_EXCEPT assortment: all but the Toaster */
    exceptChannelA: { id: string; token: string };
    products: {
        kettle: SearchContractProduct;
        toaster: SearchContractProduct;
        mug: SearchContractProduct;
        lamp: SearchContractProduct;
        blender: SearchContractProduct;
    };
    facetValues: { red: string; blue: string };
    /** A Collection of Store A with the Kettle and the Toaster */
    collectionA: string;
    seller: { id: string; listingId: string };
}

/**
 * @description
 * One case of the search plugin contract. `run` makes its searches and returns one message per
 * failed check, so an empty array is a pass. It doesn't throw on a failed check, so that a test
 * runner can report every failure at once.
 *
 * @docsCategory testing
 * @docsPage Search plugin contract
 * @since 4.0.0
 */
export interface SearchContractCase {
    /** A stable id, for runners that skip or mark a case */
    id: string;
    /** What the case requires of the plugin, as a sentence */
    description: string;
    run: (env: SearchContractEnvironment, fixture: SearchContractFixture) => Promise<string[]>;
}
