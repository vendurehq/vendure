import { CurrencyCode, Permission } from '@vendure/common/lib/generated-types';
import { TransactionalConnection, VendureConfig } from '@vendure/core';
import { SimpleGraphQLClient, TestEnvironment } from '@vendure/testing';

/** Stands for the default Channel wherever a fixture refers to a Channel by its code. */
export const DEFAULT = 'default';

export type ProductSlug = 'mug' | 'tshirt' | 'poster' | 'lamp';

export interface FixtureChannel {
    code: string;
    /** Defaults to the currency of the default Channel (USD). */
    currencyCode?: CurrencyCode;
    /**
     * Further currencies, each with its own variant prices, as a factor of the gross (tax
     * included) price in the default Channel. `priceFactor` does not apply to them.
     */
    extraCurrencies?: Partial<Record<CurrencyCode, number>>;
    /** The name of the tax and shipping zone. Defaults to "Europe". */
    zone?: string;
    products: ProductSlug[];
    /**
     * The price in this Channel's default currency, as a factor of the gross (tax included)
     * price in the default Channel, if the Channel has `pricesIncludeTax: true`.
     */
    priceFactor?: number;
    /**
     * The code of a CustomerPool for the Channel's Store, created if it does not exist. Defaults
     * to the default pool. Stands for a v3 install whose Channels had separate customers.
     */
    customerPool?: string;
}

export interface FixtureDefinition {
    /** Part of the name of the test database, so keep it short. */
    name: string;
    description: string;
    /** Config overrides on top of the e2e test config. */
    config?: Partial<VendureConfig>;
    /**
     * Creates Channels which cannot be declared in `channels`, such as the Channels that a
     * plugin creates. Returns them so that the declarations below can refer to them by code.
     */
    setup?: (clients: FixtureClients) => Promise<Array<{ id: string; code: string; token: string }>>;
    channels?: FixtureChannel[];
    /**
     * Assigns products to Channels which were created by `setup`. If such a Channel has
     * `pricesIncludeTax: false`, `priceFactor` applies to the net price.
     */
    productAssignments?: Array<{ channel: string; products: ProductSlug[]; priceFactor?: number }>;
    stockLocations?: Array<{ name: string; channels: string[] }>;
    /** One Administrator per entry, with one Role granted on each of the Channels. */
    admins?: Array<{ name: string; permissions: Permission[]; channels: string[] }>;
    /**
     * One API key per entry, with one Role granted on each of the Channels. It is created on
     * the first of them, so it is a member of that Channel and the default Channel.
     */
    apiKeys?: Array<{ name: string; permissions: Permission[]; channels: string[] }>;
    /** Customers are created through the Admin API with the Channel token. Password: "test". */
    customers?: Array<{ emailAddress: string; channel: string }>;
    customerGroups?: Array<{ name: string; members: Array<{ channel: string; emailAddress: string }> }>;
    collections?: Array<{ name: string; channels: string[] }>;
    promotions?: Array<{ name: string; channels: string[] }>;
    /** Shared shipping methods created on the default Channel and assigned to each listed Channel. */
    shippingMethods?: Array<{ code: string; channels: string[] }>;
    /** Shared payment methods created on the default Channel and assigned to each listed Channel. */
    paymentMethods?: Array<{ code: string; channels: string[] }>;
    /** Each order is placed and paid through the Shop API. */
    orders?: Array<{
        channel: string;
        emailAddress: string;
        products: ProductSlug[];
        /**
         * The seller Channel of a product, by slug: the product is bought from the Seller of that
         * Channel, which gets an approved Listing of it in the Store of the order and stock in its
         * own StockLocation. A product with no seller is the Store's own offer.
         */
        sellers?: Partial<Record<ProductSlug, string>>;
        /**
         * The codes of existing shipping methods. Defaults to a method which is created in the
         * Channel.
         */
        shippingMethods?: string[];
        /** Defaults to a payment method which is created in the Channel. */
        paymentMethod?: string;
    }>;
}

export interface FixtureClients {
    adminClient: SimpleGraphQLClient;
    shopClient: SimpleGraphQLClient;
    connection: TransactionalConnection;
}

export type LoadedFixture = TestEnvironment & {
    /** The id and token of every Channel of the fixture, keyed by code ({@link DEFAULT} included). */
    channels: Record<string, { id: string; token: string }>;
    /** The secret of every API key of the fixture, keyed by name. */
    apiKeys: Record<string, string>;
};
