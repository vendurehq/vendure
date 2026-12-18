import { CurrencyCode } from '@vendure/common/lib/generated-types';

import { catalogAdmin, catalogAndOrderReader, orderAdmin } from './permissions';
import { DEFAULT, FixtureDefinition } from './types';

export * from './load-fixture';
export * from './summarize';
export * from './types';

export const singleShop: FixtureDefinition = {
    name: 'single_shop',
    description: 'One Channel only',
    stockLocations: [{ name: 'Second Warehouse', channels: [DEFAULT] }],
    admins: [{ name: 'orders', permissions: orderAdmin, channels: [DEFAULT] }],
    apiKeys: [{ name: 'integration', permissions: catalogAndOrderReader, channels: [DEFAULT] }],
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
        // A catalog manager who also reads the orders of one Store
        { name: 'de-catalog', permissions: catalogAndOrderReader, channels: ['de'] },
    ],
    apiKeys: [{ name: 'integration', permissions: catalogAndOrderReader, channels: ['ch'] }],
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
    apiKeys: [{ name: 'integration', permissions: catalogAndOrderReader, channels: ['app'] }],
    customers: [{ emailAddress: 'ann@example.com', channel: 'web' }],
    collections: [{ name: 'featured', channels: ['web', 'app'] }],
    promotions: [{ name: 'welcome', channels: ['web', 'app'] }],
    orders: [
        { channel: 'web', emailAddress: 'ann@example.com', products: ['mug'] },
        { channel: 'app', emailAddress: 'ann@example.com', products: ['tshirt'] },
    ],
};

export const tenants: FixtureDefinition = {
    name: 'tenants',
    description: 'A Channel per tenant, each with its own customers (a CustomerPool per tenant)',
    channels: [
        { code: 'acme', products: ['mug', 'tshirt'], customerPool: 'acme' },
        { code: 'globex', products: ['poster', 'lamp'], priceFactor: 1.5, customerPool: 'globex' },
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
    apiKeys: [{ name: 'integration', permissions: catalogAndOrderReader, channels: ['acme'] }],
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
    apiKeys: [{ name: 'integration', permissions: catalogAndOrderReader, channels: ['wholesale'] }],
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
 * The `poolForChannel` option which gives each Channel the CustomerPool which the fixture declares,
 * or `undefined` when every Channel is in the default pool.
 */
export function fixturePools(
    fixture: FixtureDefinition,
): ((channel: { code: string }) => string) | undefined {
    const pools = new Map((fixture.channels ?? []).map(c => [c.code, c.customerPool ?? 'default']));
    return [...pools.values()].some(pool => pool !== 'default')
        ? channel => pools.get(channel.code) ?? 'default'
        : undefined;
}

/**
 * The fixtures which need no plugin. A test server cannot change its plugins within one spec
 * file, so the fixture in `./multivendor` has to be loaded in a spec file of its own.
 */
export const v3ChannelFixtures = [singleShop, regions, touchpoints, tenants, b2bSegments];
