import { CurrencyCode, Permission } from '@vendure/common/lib/generated-types';
import { ChannelIdentityScopeStrategy } from '@vendure/core';
import { CONNECTED_PAYMENT_METHOD_CODE } from 'dev-server/example-plugins/multivendor-plugin/constants';
import { MultivendorPlugin } from 'dev-server/example-plugins/multivendor-plugin/multivendor.plugin';

import { registerSellerDocument } from '../../graphql/shop-definitions';

import { assignPaymentMethodsDocument, getPaymentMethodsDocument } from './fixture-definitions';
import { DEFAULT, FixtureDefinition } from './types';

export * from './load-fixture';
export * from './types';

const orderAdmin = [Permission.ReadOrder, Permission.UpdateOrder];
const catalogAdmin = [Permission.ReadCatalog, Permission.UpdateCatalog];

export const singleShop: FixtureDefinition = {
    name: 'single_shop',
    description: 'One Channel only',
    stockLocations: [{ name: 'Second Warehouse', channels: [DEFAULT] }],
    admins: [{ name: 'orders', permissions: orderAdmin, channels: [DEFAULT] }],
    apiKeys: [{ name: 'integration', permissions: catalogAdmin, channels: [DEFAULT] }],
    customers: [{ emailAddress: 'ann@example.com', channel: DEFAULT }],
    customerGroups: [{ name: 'VIP', members: [{ channel: DEFAULT, emailAddress: 'ann@example.com' }] }],
    collections: [{ name: 'featured', channels: [DEFAULT] }],
    promotions: [{ name: 'welcome', channels: [DEFAULT] }],
    orders: [{ channel: DEFAULT, emailAddress: 'ann@example.com', products: ['mug'] }],
};

export const regions: FixtureDefinition = {
    name: 'regions',
    description: 'One brand with a Channel per country, mostly the same products, different currencies',
    channels: [
        {
            code: 'de',
            currencyCode: CurrencyCode.EUR,
            zone: 'Germany',
            products: ['mug', 'tshirt', 'poster'],
        },
        {
            code: 'at',
            currencyCode: CurrencyCode.EUR,
            products: ['mug', 'tshirt', 'poster'],
            priceFactor: 1.1,
        },
        {
            code: 'ch',
            currencyCode: CurrencyCode.CHF,
            extraCurrencies: { [CurrencyCode.EUR]: 1.5 },
            zone: 'Switzerland',
            products: ['mug', 'tshirt', 'lamp'],
            priceFactor: 2,
        },
    ],
    stockLocations: [
        { name: 'EU Warehouse', channels: ['de', 'at'] },
        { name: 'Swiss Warehouse', channels: ['ch'] },
    ],
    admins: [
        { name: 'head-office', permissions: catalogAdmin, channels: [DEFAULT] },
        { name: 'dach', permissions: orderAdmin, channels: ['de', 'at', 'ch'] },
    ],
    apiKeys: [{ name: 'integration', permissions: catalogAdmin, channels: ['ch'] }],
    customers: [
        { emailAddress: 'ann@example.com', channel: 'de' },
        { emailAddress: 'ben@example.com', channel: 'ch' },
    ],
    collections: [{ name: 'featured', channels: ['de', 'at', 'ch'] }],
    promotions: [{ name: 'welcome', channels: ['de', 'at', 'ch'] }],
    orders: [
        { channel: 'de', emailAddress: 'ann@example.com', products: ['mug'] },
        { channel: 'ch', emailAddress: 'ben@example.com', products: ['lamp'] },
    ],
};

export const touchpoints: FixtureDefinition = {
    name: 'touchpoints',
    description: 'A web and an app Channel with the same products and prices',
    channels: [
        { code: 'web', products: ['mug', 'tshirt', 'poster'] },
        { code: 'app', products: ['mug', 'tshirt', 'poster'] },
    ],
    stockLocations: [
        { name: 'Shared Warehouse', channels: ['web', 'app'] },
        { name: 'App Pickup Point', channels: ['app'] },
    ],
    admins: [
        { name: 'manager', permissions: catalogAdmin, channels: [DEFAULT] },
        { name: 'support', permissions: orderAdmin, channels: ['web', 'app'] },
    ],
    apiKeys: [{ name: 'integration', permissions: catalogAdmin, channels: ['app'] }],
    customers: [{ emailAddress: 'ann@example.com', channel: 'web' }],
    collections: [{ name: 'featured', channels: ['web', 'app'] }],
    promotions: [{ name: 'welcome', channels: ['web', 'app'] }],
    orders: [
        { channel: 'web', emailAddress: 'ann@example.com', products: ['mug'] },
        { channel: 'app', emailAddress: 'ann@example.com', products: ['tshirt'] },
    ],
};

/**
 * Uses the multivendor example plugin of the dev-server. "bobs-parts" is a pure seller, and
 * "alices-wares" also has a storefront order of its own.
 */
export const multivendor: FixtureDefinition = {
    name: 'multivendor',
    description: 'A marketplace with two seller Channels and Aggregate and Seller orders',
    config: { plugins: [MultivendorPlugin.init({ platformFeePercent: 10, platformFeeSKU: 'FEE' })] },
    async setup({ adminClient, shopClient }) {
        const sellers: Array<{ id: string; code: string; token: string }> = [];
        for (const [shopName, firstName] of [
            ["Bob's Parts", 'bob'],
            ["Alice's Wares", 'alice'],
        ]) {
            const { registerNewSeller } = await shopClient.query(registerSellerDocument, {
                input: {
                    shopName,
                    seller: {
                        firstName,
                        lastName: 'Seller',
                        emailAddress: `${firstName}@example.com`,
                        password: 'test',
                    },
                },
            } as never);
            sellers.push(registerNewSeller as (typeof sellers)[number]);
        }
        // A seller needs the connected payment method to take orders on its own storefront
        const { paymentMethods } = await adminClient.query(getPaymentMethodsDocument);
        await adminClient.query(assignPaymentMethodsDocument, {
            input: {
                channelId: sellers[1].id,
                paymentMethodIds: paymentMethods.items
                    .filter(m => m.code === CONNECTED_PAYMENT_METHOD_CODE)
                    .map(m => m.id),
            },
        });
        return sellers;
    },
    productAssignments: [
        { channel: 'bobs-parts', products: ['mug', 'tshirt'] },
        { channel: 'alices-wares', products: ['poster'], priceFactor: 1.2 },
    ],
    // alice (created by the plugin) and "alice-support" hold roles on "alices-wares"
    admins: [
        { name: 'operator', permissions: orderAdmin, channels: [DEFAULT] },
        { name: 'alice-support', permissions: orderAdmin, channels: ['alices-wares'] },
    ],
    apiKeys: [{ name: 'integration', permissions: catalogAdmin, channels: ['alices-wares'] }],
    customers: [{ emailAddress: 'ann@example.com', channel: DEFAULT }],
    collections: [{ name: 'featured', channels: [DEFAULT] }],
    promotions: [{ name: 'welcome', channels: [DEFAULT] }],
    orders: [
        {
            channel: DEFAULT,
            emailAddress: 'ann@example.com',
            products: ['mug', 'poster'],
            paymentMethod: CONNECTED_PAYMENT_METHOD_CODE,
        },
        {
            channel: 'alices-wares',
            emailAddress: 'ann@example.com',
            products: ['poster'],
            paymentMethod: CONNECTED_PAYMENT_METHOD_CODE,
        },
    ],
};

export const tenants: FixtureDefinition = {
    name: 'tenants',
    description: 'A Channel per tenant, each with its own customers (ChannelIdentityScopeStrategy)',
    config: { authOptions: { identityScopeStrategy: new ChannelIdentityScopeStrategy() } },
    channels: [
        { code: 'acme', products: ['mug', 'tshirt'] },
        { code: 'globex', products: ['poster', 'lamp'], priceFactor: 1.5 },
    ],
    stockLocations: [
        { name: 'Acme Warehouse', channels: ['acme'] },
        { name: 'Globex Warehouse', channels: ['globex'] },
    ],
    admins: [
        { name: 'platform', permissions: orderAdmin, channels: [DEFAULT] },
        { name: 'acme-admin', permissions: orderAdmin, channels: ['acme'] },
        { name: 'globex-admin', permissions: orderAdmin, channels: ['globex'] },
    ],
    apiKeys: [{ name: 'integration', permissions: catalogAdmin, channels: ['acme'] }],
    // The same email address is a different Customer on each tenant
    customers: [
        { emailAddress: 'ann@example.com', channel: 'acme' },
        { emailAddress: 'ann@example.com', channel: 'globex' },
    ],
    collections: [
        { name: 'acme-picks', channels: ['acme'] },
        { name: 'globex-picks', channels: ['globex'] },
    ],
    promotions: [
        { name: 'acme-sale', channels: ['acme'] },
        { name: 'globex-sale', channels: ['globex'] },
    ],
    orders: [
        { channel: 'acme', emailAddress: 'ann@example.com', products: ['mug'] },
        { channel: 'globex', emailAddress: 'ann@example.com', products: ['lamp'] },
    ],
};

/**
 * "wholesale" and "education" sell the same products as the default Channel at other prices to
 * a subset of customers. "trade" does so with a different product subset.
 */
export const b2bSegments: FixtureDefinition = {
    name: 'b2b_segments',
    description: 'A Channel per B2B customer segment, each with a customer group',
    channels: [
        { code: 'wholesale', products: ['mug', 'tshirt', 'poster', 'lamp'], priceFactor: 0.7 },
        { code: 'education', products: ['mug', 'tshirt', 'poster', 'lamp'], priceFactor: 0.9 },
        { code: 'trade', products: ['poster', 'lamp'], priceFactor: 0.8 },
    ],
    stockLocations: [{ name: 'Wholesale Warehouse', channels: ['wholesale', 'trade'] }],
    admins: [
        { name: 'sales', permissions: orderAdmin, channels: [DEFAULT] },
        { name: 'key-accounts', permissions: orderAdmin, channels: ['wholesale', 'trade'] },
    ],
    apiKeys: [{ name: 'integration', permissions: catalogAdmin, channels: ['wholesale'] }],
    customers: [
        { emailAddress: 'retail@example.com', channel: DEFAULT },
        { emailAddress: 'wholesale@example.com', channel: 'wholesale' },
        { emailAddress: 'school@example.com', channel: 'education' },
        { emailAddress: 'builder@example.com', channel: 'trade' },
    ],
    customerGroups: [
        { name: 'Wholesalers', members: [{ channel: 'wholesale', emailAddress: 'wholesale@example.com' }] },
        { name: 'Schools', members: [{ channel: 'education', emailAddress: 'school@example.com' }] },
        { name: 'Tradespeople', members: [{ channel: 'trade', emailAddress: 'builder@example.com' }] },
    ],
    collections: [{ name: 'featured', channels: ['wholesale', 'education'] }],
    promotions: [{ name: 'bulk', channels: ['wholesale'] }],
    orders: [
        { channel: 'wholesale', emailAddress: 'wholesale@example.com', products: ['mug', 'lamp'] },
        { channel: 'education', emailAddress: 'school@example.com', products: ['tshirt'] },
        { channel: 'trade', emailAddress: 'builder@example.com', products: ['poster'] },
    ],
};

/**
 * The fixtures which need no plugin. A test server cannot change its plugins within one spec
 * file, so {@link multivendor} has to be loaded in a spec file of its own.
 */
export const v3ChannelFixtures = [singleShop, regions, touchpoints, tenants, b2bSegments];
