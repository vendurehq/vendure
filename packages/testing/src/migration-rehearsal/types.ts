import { SimpleGraphQLClient } from '../simple-graphql-client';

/**
 * @description
 * The clients which {@link captureBehaviour} sends its requests with. They are left signed in as
 * the SuperAdmin (Admin API) and as an anonymous shopper (Shop API).
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export interface RehearsalClients {
    adminClient: SimpleGraphQLClient;
    shopClient: SimpleGraphQLClient;
}

/**
 * @description
 * The sign-in of an Administrator or a Customer.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export interface RehearsalCredentials {
    emailAddress: string;
    password: string;
}

/**
 * @description
 * The four probes of {@link captureBehaviour}.
 *
 * - `visibleOrders`: the orders each Administrator and each API key can see with each token.
 * - `buyerPays`: the line prices and the subtotal of each buyer's cart.
 * - `orderDestinations`: where an export sends each order: its Store, Market, SalesChannel and
 *   Seller, and for a seller order its aggregate order and that order's Store.
 * - `storefronts`: what each token opens for an anonymous shopper: the scope and the first page of
 *   products, with their prices.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export type BehaviourProbe = 'visibleOrders' | 'buyerPays' | 'orderDestinations' | 'storefronts';

/**
 * @description
 * What {@link captureBehaviour} probes. Every name is a stable label, such as a Channel code, so
 * that two snapshots taken before and after a migration can be compared.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export interface RehearsalPlan {
    /**
     * @description
     * The tokens to probe, by name. `marketCodes` names the other Markets of the token whose
     * storefront is also opened, with the Market header.
     */
    tokens: Record<string, { token: string; marketCodes?: string[] }>;
    /** The Administrators, by name. The SuperAdmin is always probed, as `superadmin`. */
    admins?: Record<string, RehearsalCredentials>;
    /**
     * @description
     * The secret of each API key, by name. The server's `authOptions.tokenMethod` must include
     * `'api-key'`, or every API key is `'forbidden'`.
     */
    apiKeys?: Record<string, string>;
    /**
     * @description
     * The header which carries an API key.
     *
     * @default 'vendure-api-key'
     */
    apiKeyHeader?: string;
    /** Each buyer, who puts one variant of each product, by slug, in a cart with the token. */
    buyers?: Array<RehearsalCredentials & { token: string; productSlugs: string[] }>;
    /**
     * @description
     * Reads the scope of the token from a `rehearsalScope` Shop API query, which a plugin of the
     * server must add: `rehearsalScope: { store, market, salesChannel, currencyCode,
     * languageCode }`, the codes which the request context has.
     *
     * @default false
     */
    readScope?: boolean;
    /**
     * @description
     * The number of products on the first page of a storefront.
     *
     * @default 20
     */
    firstPage?: number;
    /**
     * @description
     * The probes to run.
     *
     * @default every probe
     */
    probes?: BehaviourProbe[];
}

/**
 * @description
 * What a token shows to an anonymous shopper. The products are keyed by slug, and their variants
 * by SKU.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export interface StorefrontSnapshot {
    channel: string;
    scope?: Record<string, string | null>;
    totalItems: number;
    products: Record<string, Record<string, Record<string, unknown>>>;
}

/**
 * @description
 * Where an export sends an order. Stores, Markets and SalesChannels are named by code, and Sellers
 * by name. `null` where the order has none. The lines say whose offer each line is.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export interface OrderDestination {
    type: string;
    store: string | null;
    market: string | null;
    salesChannel: string | null;
    seller: string | null;
    aggregateOrder: string | null;
    aggregateStore: string | null;
    /** Each line, in order, as `'<sku>: <Seller name, or shop> at <unitPrice>'` */
    lines: string[];
}

/**
 * @description
 * The result of {@link captureBehaviour}, which is plain JSON. A probe which was not run is
 * missing.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export interface BehaviourSnapshot {
    /** The order codes, sorted, or `'forbidden'`, by actor and token */
    visibleOrders?: Record<string, Record<string, string[] | 'forbidden'>>;
    /** By `'<token> <emailAddress>'` */
    buyerPays?: Record<string, { lines: Record<string, string>; subTotal: string }>;
    /** By token name, then by order code */
    orderDestinations?: Record<string, Record<string, OrderDestination>>;
    /** By token name, or `'<token> <marketCode>'` */
    storefronts?: Record<string, StorefrontSnapshot>;
}

/**
 * @description
 * One difference between two snapshots: the value at `path` under `probe`. `undefined` where one
 * snapshot has no value there.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export interface BehaviourDifference {
    probe: BehaviourProbe;
    path: string[];
    before: unknown;
    after: unknown;
}

/**
 * @description
 * A difference which a migration makes on purpose. `name` is the documented name it is reported
 * under.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export interface AcceptedDifference {
    name: string;
    matches(
        difference: BehaviourDifference,
        snapshots: { before: BehaviourSnapshot; after: BehaviourSnapshot },
    ): boolean;
}

/**
 * @description
 * The result of {@link compareBehaviour}.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export interface BehaviourComparison {
    /** The differences which no accepted difference matches. Empty when the behaviour is kept. */
    differences: BehaviourDifference[];
    /** The differences which an accepted difference matches, with its name. */
    accepted: Array<BehaviourDifference & { acceptedAs: string }>;
}
