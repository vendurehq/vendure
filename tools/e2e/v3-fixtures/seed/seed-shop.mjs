// The data of the fixture shop, written through the Admin and Shop APIs of the v3 server. Every
// step runs in a fixed order, so the ids, order codes and tokens are the same on every build.
import {
    compareIds,
    PAYMENT_HANDLER_CODE,
    SELLER_PAYMENT_METHOD_CODE,
    SELLER_SHIPPING_CHECKER_CODE,
} from './v3-config.mjs';

const DEFAULT_TOKEN = 'v3fx-default';
const DEFAULT_CODE = '__default_channel__';

const orderAdmin = ['ReadOrder', 'UpdateOrder', 'ReadCustomer'];
const catalogAdmin = ['ReadCatalog', 'UpdateCatalog'];
const catalogAndOrderReader = [...catalogAdmin, 'ReadOrder'];

/**
 * The Channels, by the v3 usage pattern that the v4 migration detects. `products` are assigned
 * with `priceFactor`. `seller` gives the Channel a Seller of its own. `sellerKind` is the kind
 * that the Seller detection of the v4 migration (`detectSellerChannels()`) gives the Channel.
 */
const CHANNELS = [
    // One brand with a Channel per country
    {
        code: 'de',
        pattern: 'region',
        currency: 'EUR',
        zone: 'Germany',
        products: ['mug', 'tshirt', 'poster', 'ebook'],
        trackInventory: false,
    },
    {
        code: 'at',
        pattern: 'region',
        currency: 'EUR',
        zone: 'Europe',
        products: ['mug', 'tshirt', 'poster', 'ebook'],
        priceFactor: 1.1,
    },
    {
        code: 'ch',
        pattern: 'region',
        currency: 'CHF',
        extraCurrencies: { EUR: 1.5 },
        zone: 'Switzerland',
        products: ['mug', 'tshirt', 'lamp'],
        priceFactor: 2,
        outOfStockThreshold: 3,
    },
    // The same shop on the web and in an app
    {
        code: 'web',
        pattern: 'touchpoint',
        products: ['mug', 'tshirt', 'poster', 'tote-bag', 'beeswax-candle'],
    },
    {
        code: 'app',
        pattern: 'touchpoint',
        products: ['mug', 'tshirt', 'poster', 'tote-bag', 'beeswax-candle'],
    },
    // B2B segments: other prices for some customers, net prices
    {
        code: 'wholesale',
        pattern: 'b2b',
        products: ['mug', 'tshirt', 'poster', 'lamp', 'ebook', 'tote-bag'],
        priceFactor: 0.7,
        pricesIncludeTax: false,
    },
    {
        code: 'trade',
        pattern: 'b2b',
        products: ['poster', 'lamp'],
        priceFactor: 0.8,
        pricesIncludeTax: false,
    },
    // Tenants, each with customers of its own
    { code: 'acme', pattern: 'tenant', products: ['mug', 'tshirt'] },
    { code: 'globex', pattern: 'tenant', products: ['poster', 'lamp'], priceFactor: 1.5 },
    // A marketplace, as in the v3 multivendor example: each Seller's products are in its Channel
    // and the default Channel only, and the marketplace (the default Channel) sells them in seller
    // Orders. Bob's Parts is a pure Seller: no storefront Orders and no Customers of its own.
    {
        code: 'bobs-parts',
        pattern: 'seller',
        seller: "Bob's Parts",
        products: ['brake-pads', 'bike-chain'],
        sellerKind: 'seller',
    },
    // Alice's Wares also sells in a storefront of its own
    {
        code: 'alices-wares',
        pattern: 'seller-and-store',
        seller: "Alice's Wares",
        products: ['ceramic-vase'],
        priceFactor: 1.2,
        sellerKind: 'seller-and-store',
    },
    // A Seller whose products are in other Channels too (web and app). The detection reads it as a
    // Store, the safe fallback, and the `sellerChannels` option can make it a Seller.
    {
        code: 'carols-crafts',
        pattern: 'shared-seller',
        seller: "Carol's Crafts",
        products: ['beeswax-candle'],
        sellerKind: 'store',
    },
];

const STOCK_LOCATIONS = [
    { name: 'EU Warehouse', channels: ['de', 'at'] },
    { name: 'Swiss Warehouse', channels: ['ch'] },
    { name: 'Shared Warehouse', channels: ['web', 'app', 'wholesale', 'trade'] },
    { name: 'Acme Warehouse', channels: ['acme'] },
    { name: 'Globex Warehouse', channels: ['globex'] },
    { name: "Bob's Warehouse", channels: ['bobs-parts'] },
    { name: "Alice's Warehouse", channels: ['alices-wares'] },
    { name: "Carol's Workshop", channels: ['carols-crafts'] },
];

/** One Role per Administrator, granted on its Channels. */
const ADMINS = [
    { name: 'head-office', permissions: catalogAdmin, channels: [DEFAULT_CODE] },
    { name: 'operator', permissions: orderAdmin, channels: [DEFAULT_CODE] },
    { name: 'dach', permissions: orderAdmin, channels: ['de', 'at', 'ch'] },
    { name: 'de-catalog', permissions: catalogAndOrderReader, channels: ['de'] },
    { name: 'support', permissions: orderAdmin, channels: ['web', 'app'] },
    { name: 'key-accounts', permissions: orderAdmin, channels: ['wholesale', 'trade'] },
    { name: 'acme-admin', permissions: orderAdmin, channels: ['acme'] },
    { name: 'globex-admin', permissions: orderAdmin, channels: ['globex'] },
    { name: 'bob', permissions: [...orderAdmin, ...catalogAdmin], channels: ['bobs-parts'] },
    { name: 'alice', permissions: [...orderAdmin, ...catalogAdmin], channels: ['alices-wares'] },
];

const API_KEYS = [
    { name: 'erp', permissions: catalogAndOrderReader, channels: ['ch'] },
    { name: 'tenant-sync', permissions: ['ReadOrder'], channels: ['acme', 'globex'] },
];

/** Customers with a password ("test") have a User. A second Customer with the same email has none. */
const CUSTOMERS = [
    { email: 'retail@example.com', channel: DEFAULT_CODE, password: true },
    { email: 'ann@example.com', channel: 'de', password: true },
    { email: 'ben@example.com', channel: 'ch', password: true },
    { email: 'carl@example.com', channel: 'web', password: true },
    { email: 'wholesale@example.com', channel: 'wholesale', password: true },
    { email: 'builder@example.com', channel: 'trade', password: true },
    { email: 'ann@acme.example.com', channel: 'acme', password: true },
    // The same email address in two tenants: two Customers
    { email: 'eve@example.com', channel: 'acme', password: true },
    { email: 'eve@example.com', channel: 'globex', password: false },
    { email: 'dana@example.com', channel: 'alices-wares', password: true },
];

/**
 * The orders, in the order they are placed. `after` is what happens to a settled order.
 * `sellers` are the Sellers whose ShippingMethods ship the order (a multivendor order).
 */
const ORDERS = [
    {
        channel: 'de',
        email: 'ann@example.com',
        lines: { 'TSHIRT-S': 1, MUG: 2 },
        after: ['fulfil', 'deliver'],
    },
    {
        channel: DEFAULT_CODE,
        email: 'retail@example.com',
        lines: { MUG: 3, POSTER: 1 },
        after: ['cancel-one-mug'],
    },
    { channel: 'ch', email: 'ben@example.com', lines: { LAMP: 1 } },
    { channel: 'ch', email: 'ben@example.com', currency: 'EUR', lines: { MUG: 2 }, after: ['fulfil'] },
    { channel: 'web', email: 'carl@example.com', lines: { 'TSHIRT-L': 2, TOTE: 1 }, after: ['modify'] },
    { channel: 'app', email: 'carl@example.com', lines: { MUG: 1 }, stop: 'AddingItems' },
    {
        channel: 'wholesale',
        email: 'wholesale@example.com',
        lines: { LAMP: 2, POSTER: 4 },
        after: ['fulfil'],
    },
    { channel: 'trade', email: 'builder@example.com', lines: { POSTER: 1 }, stop: 'ArrangingPayment' },
    { channel: 'acme', email: 'ann@acme.example.com', lines: { MUG: 1 } },
    { channel: 'acme', email: 'eve@example.com', lines: { 'TSHIRT-S': 1 } },
    { channel: 'globex', email: 'guest@example.com', guest: true, lines: { LAMP: 1 }, after: ['cancel'] },
    {
        channel: DEFAULT_CODE,
        email: 'retail@example.com',
        lines: { BRAKES: 1, VASE: 1, MUG: 1 },
        sellers: ['bobs-parts', 'alices-wares'],
    },
    { channel: 'alices-wares', email: 'dana@example.com', lines: { VASE: 2 } },
    { channel: 'at', email: 'ann@example.com', lines: { EBOOK: 1, MUG: 1 } },
    {
        channel: DEFAULT_CODE,
        email: 'retail@example.com',
        lines: { 'TSHIRT-L': 1, LAMP: 1 },
        after: ['fulfil', 'deliver'],
    },
    { channel: 'web', email: 'retail@example.com', lines: { POSTER: 2, MUG: 1 }, after: ['cancel-one-line'] },
    {
        channel: DEFAULT_CODE,
        email: 'retail@example.com',
        lines: { CHAIN: 2, CANDLE: 1, MUG: 1 },
        sellers: ['bobs-parts', 'carols-crafts'],
        after: ['fulfil'],
    },
    { channel: 'web', email: 'carl@example.com', lines: { CANDLE: 3 } },
];

export async function seedShop({ admin, shop, connection }) {
    await admin.login('superadmin', 'superadmin');
    admin.channelToken = DEFAULT_TOKEN;

    // The Channel-level stock settings exist from 3.7. The global ones are what v4 moves to Channels.
    await admin.query(
        `mutation { updateGlobalSettings(input: { trackInventory: true, outOfStockThreshold: 0 }) {
            ... on GlobalSettings { id } ... on ErrorResult { errorCode message } } }`,
    );

    const zones = Object.fromEntries(
        (await admin.query(`{ zones { items { id name } } }`)).zones.items.map(z => [z.name, z.id]),
    );
    const products = await productsBySlug(admin);
    const variantIdBySku = Object.fromEntries(
        Object.values(products).flatMap(p => p.variants.map(v => [v.sku, v.id])),
    );
    const { activeChannel: defaultChannel } = await admin.query(
        `{ activeChannel { id code token seller { id } } }`,
    );

    // Sellers and Channels
    const channels = { [DEFAULT_CODE]: { ...defaultChannel, pattern: 'default', sellerKind: null } };
    for (const c of CHANNELS) {
        let sellerId;
        if (c.seller) {
            const { createSeller } = await admin.query(
                `mutation ($name: String!) { createSeller(input: { name: $name }) { id } }`,
                { name: c.seller },
            );
            sellerId = createSeller.id;
        }
        const currency = c.currency ?? 'USD';
        const { createChannel } = await admin.mutate(
            `mutation ($input: CreateChannelInput!) { createChannel(input: $input) {
                ... on Channel { id code token }
                ... on ErrorResult { errorCode message } } }`,
            {
                input: {
                    code: c.code,
                    token: `v3fx-${c.code}`,
                    defaultLanguageCode: 'en',
                    availableLanguageCodes: ['en'],
                    pricesIncludeTax: c.pricesIncludeTax ?? true,
                    defaultCurrencyCode: currency,
                    availableCurrencyCodes: [currency, ...Object.keys(c.extraCurrencies ?? {})],
                    defaultTaxZoneId: zones[c.zone ?? 'Europe'],
                    defaultShippingZoneId: zones[c.zone ?? 'Europe'],
                    sellerId,
                    trackInventory: c.trackInventory ?? true,
                    outOfStockThreshold: c.outOfStockThreshold ?? 0,
                },
            },
        );
        channels[c.code] = {
            ...createChannel,
            pattern: c.pattern,
            sellerKind: c.sellerKind ?? 'store',
            sellerId: sellerId ?? defaultChannel.seller.id,
        };
    }

    // The catalog of each Channel, in its currency, and the extra currencies of "ch"
    for (const c of CHANNELS) {
        await admin.query(
            `mutation ($input: AssignProductsToChannelInput!) { assignProductsToChannel(input: $input) { id } }`,
            {
                input: {
                    channelId: channels[c.code].id,
                    productIds: c.products.map(slug => products[slug].id),
                    priceFactor: c.priceFactor ?? 1,
                },
            },
        );
        for (const [currency, factor] of Object.entries(c.extraCurrencies ?? {})) {
            await admin.query(
                `mutation ($input: [UpdateProductVariantInput!]!) { updateProductVariants(input: $input) { id } }`,
                {
                    input: c.products.flatMap(slug =>
                        products[slug].variants.map(v => ({
                            id: v.id,
                            prices: [{ currencyCode: currency, price: Math.round(v.price * factor) }],
                        })),
                    ),
                },
                { channelToken: channels[c.code].token },
            );
        }
    }
    // A custom field on the prices of the default Channel (the recommended retail price)
    // Through the repositories: with the UUID ids of the `uuid` variant, the v3 `channelId` column of
    // the prices is a varchar, which Postgres does not compare with the uuid of the Channel
    const defaultChannelRow = await connection.getRepository('Channel').findOneOrFail({
        where: { code: DEFAULT_CODE },
    });
    const rrpRows = await connection.getRepository('ProductVariantPrice').find({
        where: { channelId: defaultChannelRow.id },
        order: { id: 'ASC' },
    });
    for (const row of rrpRows) {
        await connection.getRepository('ProductVariantPrice').update(row.id, {
            customFields: { rrp: Math.round(Number(row.price) * 1.25) },
        });
    }

    // Shipping and payment methods: the populated ones are shared by every Channel. Each Seller
    // ships its own lines, and seller orders are paid with the connected payment method.
    const { shippingMethods } = await admin.query(`{ shippingMethods { items { id code } } }`);
    const { paymentMethods } = await admin.query(`{ paymentMethods { items { id code } } }`);
    for (const c of CHANNELS) {
        await admin.query(
            `mutation ($input: AssignShippingMethodsToChannelInput!) { assignShippingMethodsToChannel(input: $input) { id } }`,
            {
                input: {
                    channelId: channels[c.code].id,
                    shippingMethodIds: shippingMethods.items.map(m => m.id),
                },
            },
        );
        await admin.query(
            `mutation ($input: AssignPaymentMethodsToChannelInput!) { assignPaymentMethodsToChannel(input: $input) { id } }`,
            {
                input: {
                    channelId: channels[c.code].id,
                    paymentMethodIds: paymentMethods.items.map(m => m.id),
                },
            },
        );
    }
    const { createPaymentMethod: connect } = await admin.query(
        `mutation ($input: CreatePaymentMethodInput!) { createPaymentMethod(input: $input) { id } }`,
        {
            input: {
                code: SELLER_PAYMENT_METHOD_CODE,
                enabled: true,
                handler: { code: PAYMENT_HANDLER_CODE, arguments: [] },
                translations: [{ languageCode: 'en', name: 'Connected payments' }],
            },
        },
    );
    for (const c of CHANNELS.filter(ch => ch.seller)) {
        const { createShippingMethod } = await admin.query(
            `mutation ($input: CreateShippingMethodInput!) { createShippingMethod(input: $input) { id } }`,
            {
                input: {
                    code: `${c.code}-shipping`,
                    fulfillmentHandler: 'manual-fulfillment',
                    checker: { code: SELLER_SHIPPING_CHECKER_CODE, arguments: [] },
                    calculator: {
                        code: 'default-shipping-calculator',
                        arguments: [
                            { name: 'rate', value: '300' },
                            { name: 'includesTax', value: 'auto' },
                            { name: 'taxRate', value: '0' },
                        ],
                    },
                    translations: [{ languageCode: 'en', name: `${c.seller} shipping` }],
                },
            },
        );
        await admin.query(
            `mutation ($input: AssignShippingMethodsToChannelInput!) { assignShippingMethodsToChannel(input: $input) { id } }`,
            { input: { channelId: channels[c.code].id, shippingMethodIds: [createShippingMethod.id] } },
        );
        await admin.query(
            `mutation ($input: AssignPaymentMethodsToChannelInput!) { assignPaymentMethodsToChannel(input: $input) { id } }`,
            { input: { channelId: channels[c.code].id, paymentMethodIds: [connect.id] } },
        );
    }

    // Stock: a StockLocation per region and Seller, with stock of the Channel's products
    const stockLocations = {};
    for (const l of STOCK_LOCATIONS) {
        const { createStockLocation } = await admin.query(
            `mutation ($input: CreateStockLocationInput!) { createStockLocation(input: $input) { id } }`,
            { input: { name: l.name } },
        );
        stockLocations[l.name] = createStockLocation.id;
        for (const code of l.channels) {
            await admin.query(
                `mutation ($input: AssignStockLocationsToChannelInput!) { assignStockLocationsToChannel(input: $input) { id } }`,
                { input: { channelId: channels[code].id, stockLocationIds: [createStockLocation.id] } },
            );
        }
        const slugs = [...new Set(l.channels.flatMap(code => CHANNELS.find(c => c.code === code).products))];
        await admin.query(
            `mutation ($input: [UpdateProductVariantInput!]!) { updateProductVariants(input: $input) { id } }`,
            {
                input: slugs.flatMap(slug =>
                    products[slug].variants.map((v, i) => ({
                        id: v.id,
                        stockLevels: [{ stockLocationId: createStockLocation.id, stockOnHand: 20 + i * 5 }],
                    })),
                ),
            },
        );
    }

    // Roles, Administrators and API keys
    const admins = [];
    for (const a of ADMINS) {
        const roleId = await createRole(admin, channels, `${a.name}-role`, a.permissions, a.channels);
        const { createAdministrator } = await admin.query(
            `mutation ($input: CreateAdministratorInput!) { createAdministrator(input: $input) { id } }`,
            {
                input: {
                    firstName: a.name,
                    lastName: 'Admin',
                    emailAddress: `${a.name}@example.com`,
                    password: 'test',
                    roleIds: [roleId],
                },
            },
        );
        admins.push({
            name: a.name,
            id: createAdministrator.id,
            emailAddress: `${a.name}@example.com`,
            channels: a.channels,
        });
    }
    // The operator also manages the catalog of "de": two Roles, on two Channels
    const extraRole = await createRole(admin, channels, 'operator-de-catalog', catalogAdmin, ['de']);
    await admin.query(
        `mutation ($id: ID!, $roleIds: [ID!]) { updateAdministrator(input: { id: $id, roleIds: $roleIds }) { id } }`,
        {
            id: admins.find(a => a.name === 'operator').id,
            roleIds: [
                (
                    await admin.query(
                        `{ roles(options: { filter: { code: { eq: "operator-role" } } }) { items { id } } }`,
                    )
                ).roles.items[0].id,
                extraRole,
            ],
        },
    );
    const apiKeys = [];
    for (const k of API_KEYS) {
        const roleId = await createRole(admin, channels, `${k.name}-key-role`, k.permissions, k.channels);
        const { createApiKey } = await admin.query(
            `mutation ($input: CreateApiKeyInput!) { createApiKey(input: $input) { apiKey entityId } }`,
            { input: { roleIds: [roleId], translations: [{ languageCode: 'en', name: k.name }] } },
            { channelToken: channels[k.channels[0]].token },
        );
        apiKeys.push({
            name: k.name,
            id: createApiKey.entityId,
            apiKey: createApiKey.apiKey,
            channels: k.channels,
        });
    }

    // Customers and groups
    for (const c of CUSTOMERS) {
        await admin.mutate(
            `mutation ($input: CreateCustomerInput!, $password: String) { createCustomer(input: $input, password: $password) {
                ... on Customer { id } ... on ErrorResult { errorCode message } } }`,
            {
                input: {
                    emailAddress: c.email,
                    firstName: c.email.split('@')[0],
                    lastName: c.channel,
                    customFields: { loyaltyNumber: `L-${c.channel}-${c.email.split('@')[0]}` },
                },
                password: c.password ? 'test' : undefined,
            },
            { channelToken: channels[c.channel].token },
        );
    }
    const customerIds = async (email, channel) =>
        (
            await admin.query(
                `query ($email: String!) { customers(options: { filter: { emailAddress: { eq: $email } } }) { items { id } } }`,
                { email },
                { channelToken: channels[channel].token },
            )
        ).customers.items.map(c => c.id);
    for (const [name, members] of [
        [
            'VIP',
            [
                ['ann@example.com', 'de'],
                ['carl@example.com', 'web'],
            ],
        ],
        [
            'Wholesalers',
            [
                ['wholesale@example.com', 'wholesale'],
                ['builder@example.com', 'trade'],
            ],
        ],
    ]) {
        const ids = [];
        for (const [email, channel] of members) {
            ids.push(...(await customerIds(email, channel)));
        }
        await admin.query(
            `mutation ($input: CreateCustomerGroupInput!) { createCustomerGroup(input: $input) { id } }`,
            { input: { name, customerIds: ids } },
        );
    }

    // Collections in several Channels, with the same slug
    const facetValues = await admin.query(`{ facets { items { code values { id code } } } }`);
    const decor = facetValues.facets.items
        .find(f => f.code === 'category')
        .values.find(v => v.code === 'decor');
    for (const [name, channel] of [
        ['Featured', 'de'],
        ['Featured', 'acme'],
        ['Featured', 'globex'],
        ['Seller Picks', 'alices-wares'],
    ]) {
        await admin.query(
            `mutation ($input: CreateCollectionInput!) { createCollection(input: $input) { id } }`,
            {
                input: {
                    translations: [
                        {
                            languageCode: 'en',
                            name,
                            slug: name.toLowerCase().replaceAll(' ', '-'),
                            description: '',
                        },
                    ],
                    filters: [
                        {
                            code: 'facet-value-filter',
                            arguments: [
                                { name: 'facetValueIds', value: JSON.stringify([decor.id]) },
                                { name: 'containsAny', value: 'false' },
                            ],
                        },
                    ],
                },
            },
            { channelToken: channels[channel].token },
        );
    }

    // Promotions: an item promotion (which the 3.8 rescale and partial cancellations touch) and
    // order promotions
    const promotion = async (name, channel, action, args, couponCode) =>
        admin.mutate(
            `mutation ($input: CreatePromotionInput!) { createPromotion(input: $input) {
                ... on Promotion { id } ... on ErrorResult { errorCode message } } }`,
            {
                input: {
                    enabled: true,
                    couponCode,
                    conditions: [
                        {
                            code: 'minimum_order_amount',
                            arguments: [
                                { name: 'amount', value: '0' },
                                { name: 'taxInclusive', value: 'false' },
                            ],
                        },
                    ],
                    actions: [{ code: action, arguments: args }],
                    translations: [{ languageCode: 'en', name }],
                },
            },
            { channelToken: channels[channel].token },
        );
    await promotion('Mug deal', DEFAULT_CODE, 'products_percentage_discount', [
        { name: 'discount', value: '20' },
        { name: 'productVariantIds', value: JSON.stringify([variantIdBySku.MUG]) },
    ]);
    await promotion('Welcome', 'de', 'order_percentage_discount', [{ name: 'discount', value: '10' }]);
    await promotion('Bulk', 'wholesale', 'order_percentage_discount', [{ name: 'discount', value: '5' }]);
    await promotion('Mug deal', 'web', 'products_percentage_discount', [
        { name: 'discount', value: '15' },
        { name: 'productVariantIds', value: JSON.stringify([variantIdBySku.MUG]) },
    ]);

    // Slug and SKU duplicates: a deleted product keeps the slug that a live one reuses, and two
    // products share a SKU
    const { createProduct: retired } = await admin.query(
        `mutation { createProduct(input: { translations: [{ languageCode: en, name: "Retro Poster", slug: "retro-poster", description: "" }] }) { id } }`,
    );
    await createVariant(admin, retired.id, 'RETRO', 1500);
    await admin.query(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, { id: retired.id });
    const { createProduct: retro } = await admin.query(
        `mutation { createProduct(input: { translations: [{ languageCode: en, name: "Retro Poster", slug: "retro-poster", description: "" }] }) { id } }`,
    );
    await createVariant(admin, retro.id, 'RETRO', 1600);
    const { createProduct: travelMug } = await admin.query(
        `mutation { createProduct(input: { translations: [{ languageCode: en, name: "Travel Mug", slug: "travel-mug", description: "" }] }) { id } }`,
    );
    await createVariant(admin, travelMug.id, 'MUG', 900);

    // The plugin entity with a Channels join table
    const suppliers = connection.getRepository('Supplier');
    for (const [code, name, channelCodes] of [
        ['acme-supplies', 'Acme Supplies', [DEFAULT_CODE, 'acme']],
        ['global-goods', 'Global Goods', ['de', 'at', 'ch']],
        ['bobs-sourcing', "Bob's Sourcing", ['bobs-parts']],
    ]) {
        await suppliers.save({ code, name, channels: channelCodes.map(c => ({ id: channels[c].id })) });
    }

    // The orders
    const orders = [];
    for (const [i, o] of ORDERS.entries()) {
        orders.push(await placeOrder(shop, admin, channels, variantIdBySku, o, i));
    }

    return {
        channels: Object.entries(channels).map(([code, c]) => ({
            code,
            id: c.id,
            token: c.token,
            pattern: c.pattern,
            sellerKind: c.sellerKind,
        })),
        admins,
        apiKeys,
        customers: CUSTOMERS.map(c => ({
            emailAddress: c.email,
            channel: c.channel,
            password: c.password ? 'test' : null,
        })),
        stockLocations,
        orders: await describeOrders(admin, connection, orders),
    };
}

async function productsBySlug(admin) {
    const { products } = await admin.query(
        `{ products(options: { take: 100 }) { items { id slug variants { id sku price } } } }`,
    );
    return Object.fromEntries(products.items.map(p => [p.slug, p]));
}

async function createRole(admin, channels, code, permissions, channelCodes) {
    const { createRole } = await admin.query(
        `mutation ($input: CreateRoleInput!) { createRole(input: $input) { id } }`,
        {
            input: {
                code,
                description: code,
                permissions,
                channelIds: channelCodes.map(c => channels[c].id),
            },
        },
    );
    return createRole.id;
}

async function createVariant(admin, productId, sku, price) {
    await admin.query(
        `mutation ($input: [CreateProductVariantInput!]!) { createProductVariants(input: $input) { id } }`,
        {
            input: [
                {
                    productId,
                    sku,
                    price,
                    trackInventory: 'FALSE',
                    translations: [{ languageCode: 'en', name: sku }],
                },
            ],
        },
    );
}

async function placeOrder(shopApi, admin, channels, variantIdBySku, o, index) {
    const shop = shopApi.fork();
    const channelToken = channels[o.channel].token;
    const options = { channelToken, currencyCode: o.currency };
    if (!o.guest) {
        shop.channelToken = channelToken;
        await shop.login(o.email, 'test');
    }
    for (const [sku, quantity] of Object.entries(o.lines)) {
        await shop.mutate(
            `mutation ($id: ID!, $quantity: Int!) { addItemToOrder(productVariantId: $id, quantity: $quantity) {
                ... on Order { id } ... on ErrorResult { errorCode message } } }`,
            { id: variantIdBySku[sku], quantity },
            options,
        );
    }
    if (o.guest) {
        await shop.mutate(
            `mutation ($input: CreateCustomerInput!) { setCustomerForOrder(input: $input) {
                ... on Order { id } ... on ErrorResult { errorCode message } } }`,
            { input: { emailAddress: o.email, firstName: 'Guest', lastName: o.channel } },
            options,
        );
    }
    const { activeOrder } = await shop.query(`{ activeOrder { id code } }`, {}, options);
    const result = { input: o, index, id: activeOrder.id, code: activeOrder.code };
    if (o.stop === 'AddingItems') {
        return result;
    }
    await shop.mutate(
        `mutation ($input: CreateAddressInput!) { setOrderShippingAddress(input: $input) {
            ... on Order { id } ... on ErrorResult { errorCode message } } }`,
        {
            input: {
                fullName: o.email,
                streetLine1: `${index + 1} Main Street`,
                city: 'Town',
                postalCode: '12345',
                countryCode: { de: 'DE', ch: 'CH', at: 'AT' }[o.channel] ?? 'GB',
            },
        },
        options,
    );
    const { eligibleShippingMethods } = await shop.query(
        `{ eligibleShippingMethods { id code } }`,
        {},
        options,
    );
    const wanted = o.sellers
        ? ['standard-shipping', ...o.sellers.map(s => `${s}-shipping`)]
        : [index % 2 ? 'express-shipping' : 'standard-shipping'];
    const methodIds = wanted.map(code => {
        const method = eligibleShippingMethods.find(m => m.code === code);
        if (!method) {
            throw new Error(`Order ${index}: the shipping method ${code} is not eligible`);
        }
        return method.id;
    });
    await shop.mutate(
        `mutation ($ids: [ID!]!) { setOrderShippingMethod(shippingMethodId: $ids) {
            ... on Order { id } ... on ErrorResult { errorCode message } } }`,
        { ids: methodIds },
        options,
    );
    await shop.mutate(
        `mutation { transitionOrderToState(state: "ArrangingPayment") {
            ... on Order { id } ... on OrderStateTransitionError { errorCode message transitionError } } }`,
        {},
        options,
    );
    if (o.stop === 'ArrangingPayment') {
        return result;
    }
    await shop.mutate(
        `mutation { addPaymentToOrder(input: { method: "standard-payment", metadata: {} }) {
            ... on Order { id state } ... on ErrorResult { errorCode message } } }`,
        {},
        options,
    );
    for (const step of o.after ?? []) {
        await afterSettled(admin, result.id, step);
    }
    return result;
}

const ORDER_LINES = `{ order(id: $id) { id state lines { id quantity productVariant { sku } } payments { id } fulfillments { id } } }`;

async function afterSettled(admin, orderId, step) {
    const { order } = await admin.query(`query ($id: ID!) ${ORDER_LINES}`, { id: orderId });
    // The API lists the lines in the order the database returns them
    order.lines.sort((a, b) => compareIds(a.id, b.id));
    switch (step) {
        case 'fulfil': {
            const { addFulfillmentToOrder } = await admin.mutate(
                `mutation ($input: FulfillOrderInput!) { addFulfillmentToOrder(input: $input) {
                    ... on Fulfillment { id } ... on ErrorResult { errorCode message } } }`,
                {
                    input: {
                        lines: order.lines.map(l => ({ orderLineId: l.id, quantity: l.quantity })),
                        handler: {
                            code: 'manual-fulfillment',
                            arguments: [
                                { name: 'method', value: 'post' },
                                { name: 'trackingCode', value: `TRACK-${orderId}` },
                            ],
                        },
                    },
                },
            );
            await transitionFulfillment(admin, addFulfillmentToOrder.id, 'Shipped');
            return;
        }
        case 'deliver':
            await transitionFulfillment(admin, order.fulfillments[0].id, 'Delivered');
            return;
        case 'cancel-one-mug':
        case 'cancel-one-line': {
            const line =
                step === 'cancel-one-mug'
                    ? order.lines.find(l => l.productVariant.sku === 'MUG')
                    : order.lines[0];
            await admin.mutate(
                `mutation ($input: CancelOrderInput!) { cancelOrder(input: $input) {
                    ... on Order { id } ... on ErrorResult { errorCode message } } }`,
                {
                    input: {
                        orderId,
                        lines: [{ orderLineId: line.id, quantity: 1 }],
                        reason: 'Out of stock',
                    },
                },
            );
            return;
        }
        case 'cancel':
            await admin.mutate(
                `mutation ($input: CancelOrderInput!) { cancelOrder(input: $input) {
                    ... on Order { id } ... on ErrorResult { errorCode message } } }`,
                { input: { orderId, reason: 'Customer request', cancelShipping: true } },
            );
            return;
        case 'modify': {
            await transitionOrder(admin, orderId, 'Modifying');
            const line = order.lines.find(l => l.quantity > 1);
            await admin.mutate(
                `mutation ($input: ModifyOrderInput!) { modifyOrder(input: $input) {
                    ... on Order { id } ... on ErrorResult { errorCode message } } }`,
                {
                    input: {
                        dryRun: false,
                        orderId,
                        adjustOrderLines: [{ orderLineId: line.id, quantity: line.quantity - 1 }],
                        note: 'One fewer',
                        refund: { paymentId: order.payments[0].id, reason: 'One fewer' },
                    },
                },
            );
            await transitionOrder(admin, orderId, 'PaymentSettled');
            return;
        }
        default:
            throw new Error(`Unknown step ${step}`);
    }
}

async function transitionOrder(admin, id, state) {
    await admin.mutate(
        `mutation ($id: ID!, $state: String!) { transitionOrderToState(id: $id, state: $state) {
            ... on Order { id } ... on OrderStateTransitionError { errorCode message transitionError } } }`,
        { id, state },
    );
}

async function transitionFulfillment(admin, id, state) {
    await admin.mutate(
        `mutation ($id: ID!, $state: String!) { transitionFulfillmentToState(id: $id, state: $state) {
            ... on Fulfillment { id } ... on FulfillmentStateTransitionError { errorCode message transitionError } } }`,
        { id, state },
    );
}

/**
 * Every order, the seller orders included, as the v3 Admin API gives it: state, type and the
 * prices that the v4 upgrade must keep.
 */
async function describeOrders(admin, connection, placed) {
    const { orders } = await admin.query(
        `{ orders(options: { take: 200, sort: { id: ASC } }) { items {
            id code state type active currencyCode
            aggregateOrderId
            subTotal subTotalWithTax shipping shippingWithTax total totalWithTax
            lines { id productVariant { sku } quantity unitPriceWithTax linePriceWithTax proratedLinePriceWithTax discountedLinePriceWithTax }
            surcharges { sku priceWithTax }
        } } }`,
    );
    const channelOf = Object.fromEntries(placed.map(p => [p.code, p.input.channel]));
    const esc = name => connection.driver.escape(name);
    const channelRows = await connection.query(
        `SELECT o.${esc('code')} AS ${esc('order')}, c.${esc('code')} AS ${esc('channel')}
         FROM ${tableOf(connection, 'Order', 'channels')} oc
         INNER JOIN ${tableOf(connection, 'Order')} o ON o.${esc('id')} = oc.${esc('orderId')}
         INNER JOIN ${tableOf(connection, 'Channel')} c ON c.${esc('id')} = oc.${esc('channelId')}
         ORDER BY c.${esc('id')}`,
    );
    const describe = o => ({
        id: o.id,
        code: o.code,
        // The Channel the order was placed in, and every Channel it is assigned to
        channel: channelOf[o.code] ?? null,
        channels: channelRows.filter(r => r.order === o.code).map(r => r.channel),
        state: o.state,
        type: o.type,
        active: o.active,
        currencyCode: o.currencyCode,
        aggregateOrderId: o.aggregateOrderId ?? null,
        totals: {
            subTotal: o.subTotal,
            subTotalWithTax: o.subTotalWithTax,
            shipping: o.shipping,
            shippingWithTax: o.shippingWithTax,
            total: o.total,
            totalWithTax: o.totalWithTax,
        },
        // In the order of their ids: the API lists them in the order the database returns them
        lines: [...o.lines]
            .sort((a, b) => compareIds(a.id, b.id))
            .map(l => ({
                id: l.id,
                sku: l.productVariant.sku,
                quantity: l.quantity,
                unitPriceWithTax: l.unitPriceWithTax,
                linePriceWithTax: l.linePriceWithTax,
                proratedLinePriceWithTax: l.proratedLinePriceWithTax,
                discountedLinePriceWithTax: l.discountedLinePriceWithTax,
            })),
        surcharges: o.surcharges.map(s => ({ sku: s.sku, priceWithTax: s.priceWithTax })),
    });
    const listed = orders.items.map(describe);
    // The admin list leaves out active orders
    for (const p of placed.filter(p => !listed.some(o => o.code === p.code))) {
        const { order } = await admin.query(
            `query ($id: ID!) { order(id: $id) { id code state type active currencyCode aggregateOrderId
                subTotal subTotalWithTax shipping shippingWithTax total totalWithTax
                lines { id productVariant { sku } quantity unitPriceWithTax linePriceWithTax proratedLinePriceWithTax discountedLinePriceWithTax }
                surcharges { sku priceWithTax } } }`,
            { id: p.id },
            { channelToken: undefined },
        );
        listed.push(describe(order));
    }
    return listed.sort((a, b) => compareIds(a.id, b.id));
}

/**
 * The escaped name of an entity's table, or of the join table of one of its relations, for raw
 * SQL: with the `entityPrefix` and, on Postgres, the `schema` of a fixture variant.
 */
export function tableOf(connection, entity, relation) {
    const metadata = connection.getMetadata(entity);
    const table = relation
        ? metadata.findRelationWithPropertyPath(relation).junctionEntityMetadata
        : metadata;
    return table.tablePath
        .split('.')
        .map(part => connection.driver.escape(part))
        .join('.');
}
