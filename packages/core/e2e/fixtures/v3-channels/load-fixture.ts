/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    Collection,
    CollectionStore,
    ConfigService,
    FacetStore,
    FacetValueStore,
    ID,
    Listing,
    mergeConfig,
    Order,
    PaymentMethod,
    PriceList,
    PriceListEntry,
    Product,
    ProductService,
    ProductStore,
    ProductVariant,
    Promotion,
    RequestContextService,
    Seller,
    SettingsStoreEntry,
    SettingsStoreScopes,
    ShippingMethod,
    StockLocation,
    StockLocationStore,
    Store,
    TransactionalConnection,
    VendureConfig,
} from '@vendure/core';
import { V3_DEFAULT_CHANNEL_CODE } from '@vendure/core/dist/migration-utils/v3-channels';
import { createStore, E2E_DEFAULT_SALES_CHANNEL_TOKEN, createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { DataSource, In, IsNull, Like, Not } from 'typeorm';
import { expect } from 'vitest';

import {
    addItemToOrderDocument,
    addPaymentDocument,
    getEligibleShippingMethodsDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
    transitionToStateDocument,
} from '../../graphql/shop-definitions';
import { rewindStoreValueTablesToV3 } from '../../utils/catalog-assignments-v3';
import { storeScope } from '../../utils/role-scope';
import { listSellerOffers } from '../../utils/seller-offers';
import { testSuccessfulPaymentMethod } from '../test-payment-methods';

import {
    assignFixtureStockLocationsToStoresDocument,
    createFixtureAdministratorDocument,
    createFixtureApiKeyDocument,
    createFixtureCollectionDocument,
    createFixtureCustomerDocument,
    createFixtureCustomerGroupDocument,
    createFixtureCustomerPoolDocument,
    createFixturePromotionDocument,
    createFixtureRoleDocument,
    createFixtureShippingMethodDocument,
    createFixtureStockLocationDocument,
    createPaymentMethodDocument,
    getFixtureFacetsDocument,
    getFixtureProductsDocument,
    getFixtureZonesDocument,
    listFixtureCollectionsInStoresDocument,
    setFixtureSettingsDocument,
    updateFixtureVariantPricesDocument,
} from './fixture-definitions';
import { DEFAULT, FixtureDefinition, LoadedFixture, ProductSlug } from './types';
import {
    addV3ChannelRow,
    V3ChannelEntity,
    V3ChannelTablesPlugin,
    V3OrderChannel,
    V3ShippingMethodChannel,
    withV3ChannelTables,
    writeV3ChannelOfStore,
    writeV3DefaultChannel,
    writeV3OrderChannelRows,
} from './v3-channel-tables';

const zonedCountries = [
    { name: 'Germany', code: 'DE', zone: 'Germany' },
    { name: 'Switzerland', code: 'CH', zone: 'Switzerland' },
];

/**
 * Starts a test server with the data of the given fixture, and returns it. The data is built
 * with the Store API, and each Store gets the row of its Channel in the v3 `channel` table (see
 * `V3ChannelTablesPlugin`), so that it has the shape of a multi-channel installation of Vendure v3.
 * A migration test runs its migration helper against the returned server.
 *
 * The caller must call `server.destroy()`.
 *
 * @param config the result of `testConfig()` of the calling spec file. The database name contains
 * the name of the spec file, and the database initializer puts the prefix of the e2e slot in front.
 */
export async function loadFixture(
    fixture: FixtureDefinition,
    config: Required<VendureConfig>,
): Promise<LoadedFixture> {
    const env = createTestEnvironment(
        withV3ChannelTables(
            mergeConfig(
                mergeConfig(config, {
                    paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
                    settingsStoreFields: {
                        fixture: [
                            { name: 'theme', scope: SettingsStoreScopes.store },
                            { name: 'tableFilters', scope: SettingsStoreScopes.userAndStore },
                        ],
                    },
                }),
                fixture.config ?? {},
            ),
        ),
    );
    await env.server.init({
        initialData: { ...initialData, countries: [...initialData.countries, ...zonedCountries] },
        productsCsvPath: path.join(__dirname, 'products.csv'),
        customerCount: 0,
        databaseName: `fixture_${path.basename(expect.getState().testPath ?? '', '.e2e-spec.ts')}_${fixture.name}`,
    });
    try {
        await writeV3DefaultChannel(env.server);
        await assignCatalogToDefaultStore(env.server.app.get(TransactionalConnection));
        const built = await buildFixture(fixture, env);
        const queryRunner = env.server.app.get(TransactionalConnection).rawConnection.createQueryRunner();
        try {
            await rewindStoreValueTablesToV3(queryRunner);
        } finally {
            await queryRunner.release();
        }
        return { ...env, ...built };
    } catch (e) {
        await env.server.destroy();
        throw e;
    }
}

/**
 * The seed is a shared import, which writes no Store rows. In a v3 database every Product,
 * ProductVariant and Collection is assigned to the default Channel, so the fixture writes those
 * rows: the default Store has the default Channel's id.
 */
async function assignCatalogToDefaultStore(connection: TransactionalConnection) {
    const manager = connection.rawConnection.manager;
    const productIds = (await manager.find(Product, { select: { id: true } })).map(p => p.id);
    const variantIds = (await manager.find(ProductVariant, { select: { id: true } })).map(v => v.id);
    if (productIds.length) {
        await manager
            .createQueryBuilder()
            .insert()
            .into(ProductStore)
            .values(productIds.map(productId => ({ productId, storeId: 1 })))
            .orIgnore()
            .execute();
    }
    const collectionIds = (await manager.find(Collection, { select: { id: true } })).map(c => c.id);
    if (collectionIds.length) {
        await manager
            .createQueryBuilder()
            .insert()
            .into(CollectionStore)
            .values(collectionIds.map(collectionId => ({ collectionId, storeId: 1 })))
            .orIgnore()
            .execute();
    }
    if (variantIds.length) {
        await manager
            .createQueryBuilder()
            .insert()
            .into(Listing)
            .values(variantIds.map(productVariantId => ({ productVariantId, storeId: 1, sellerId: null })))
            .orIgnore()
            .execute();
    }
}

/** The country of the shipping address of an order, by the zone of its Channel. */
const zoneCountry: Record<string, string> = { Europe: 'AT', Germany: 'DE', Switzerland: 'CH' };

async function buildFixture(
    fixture: FixtureDefinition,
    { server, adminClient, shopClient }: Pick<LoadedFixture, 'server' | 'adminClient' | 'shopClient'>,
): Promise<Pick<LoadedFixture, 'channels' | 'apiKeys'>> {
    const apiKeys: LoadedFixture['apiKeys'] = {};
    const channels: LoadedFixture['channels'] = {
        [DEFAULT]: { id: 'T_1', token: E2E_DEFAULT_SALES_CHANNEL_TOKEN },
    };
    const channel = (code: string) => {
        const result = channels[code];
        if (!result) {
            throw new Error(`The fixture "${fixture.name}" has no channel "${code}"`);
        }
        return result;
    };
    /** Runs the Admin API requests of `fn` with the token of the given Channel's SalesChannel. */
    async function onChannel<T>(code: string, fn: () => Promise<T>): Promise<T> {
        adminClient.setSalesChannelToken(channel(code).token);
        try {
            return await fn();
        } finally {
            adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        }
    }
    const dataSource = server.app.get(TransactionalConnection).rawConnection;

    await adminClient.asSuperAdmin();

    // With several Stores, a request names its Store: the default one, unless a test names another
    adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    const { products } = await adminClient.query(getFixtureProductsDocument);
    const product = (slug: ProductSlug) => products.items.find(p => p.slug === slug)!;
    const { zones } = await adminClient.query(getFixtureZonesDocument);
    const zoneId = (name: string) => zones.items.find(z => z.name === name)!.id;

    for (const c of (await fixture.setup?.({
        adminClient,
        shopClient,
        connection: server.app.get(TransactionalConnection),
    })) ?? []) {
        channels[c.code] = { id: c.id, token: c.token };
    }
    // setup() may change the session of the client
    await adminClient.asSuperAdmin();

    const poolIds: Record<string, string> = {};
    for (const c of fixture.channels ?? []) {
        if (c.customerPool && !poolIds[c.customerPool]) {
            const { createCustomerPool } = await inGlobalContext(adminClient, () =>
                adminClient.query(createFixtureCustomerPoolDocument, { code: c.customerPool! }),
            );
            poolIds[c.customerPool] = createCustomerPool.id;
        }
        const currencyCode = c.currencyCode ?? CurrencyCode.USD;
        const extraCurrencies = Object.entries(c.extraCurrencies ?? {}) as Array<[CurrencyCode, number]>;
        const store = await inGlobalContext(adminClient, () =>
            createStore(adminClient, {
                code: c.code,
                token: `${c.code}-token`,
                defaultLanguageCode: LanguageCode.en,
                currencyCode,
                availableCurrencyCodes: [currencyCode, ...extraCurrencies.map(([code]) => code)],
                // Unlike the default Channel, so that a migration has to handle both settings.
                // Their prices are then gross prices.
                pricesIncludeTax: true,
                defaultShippingZoneId: zoneId(c.zone ?? 'Europe'),
                defaultTaxZoneId: zoneId(c.zone ?? 'Europe'),
                customerPoolId: c.customerPool ? poolIds[c.customerPool] : undefined,
            }),
        );
        // The Seller of the default Channel, as the v3 Admin UI preselects it
        await writeV3ChannelOfStore(dataSource.manager, store.storeId, { sellerId: 'T_1' });
        channels[c.code] = { id: store.storeId, token: store.token };
    }

    const assignments = [
        ...(fixture.channels ?? []).map(c => ({ ...c, channel: c.code })),
        ...(fixture.productAssignments ?? []),
    ];
    for (const { channel: code, products: slugs, priceFactor } of assignments) {
        await assignProductsToStore(
            server,
            slugs.map(slug => product(slug).id),
            channel(code).id,
            priceFactor ?? 1,
        );
    }

    // Assigning a product does not assign its facets. The v3 assign mutation gave the Store a row
    // of each Facet and FacetValue, from which the rewind builds the v3 tables.
    const { facets } = await adminClient.query(getFixtureFacetsDocument);
    for (const { channel: code, products: slugs } of assignments) {
        const valueIds = slugs.flatMap(slug => product(slug).facetValues.map(v => v.id));
        const assignedFacets = facets.items.filter(f => f.values.some(v => valueIds.includes(v.id)));
        const storeId = decodeId(channel(code).id);
        await insertRows(
            dataSource,
            FacetStore,
            assignedFacets.map(f => ({ facetId: decodeId(f.id), storeId })),
        );
        await insertRows(
            dataSource,
            FacetValueStore,
            assignedFacets.flatMap(f => f.values.map(v => ({ facetValueId: decodeId(v.id), storeId }))),
        );
    }

    for (const c of fixture.channels ?? []) {
        for (const [currencyCode, factor] of Object.entries(c.extraCurrencies ?? {})) {
            await onChannel(c.code, () =>
                adminClient.query(updateFixtureVariantPricesDocument, {
                    input: c.products.flatMap(slug =>
                        product(slug).variants.map(v => ({
                            id: v.id,
                            prices: [
                                {
                                    currencyCode: currencyCode as CurrencyCode,
                                    price: Math.round(v.priceWithTax! * factor),
                                },
                            ],
                        })),
                    ),
                }),
            );
        }
    }

    for (const { name, channels: codes } of fixture.stockLocations ?? []) {
        const { createStockLocation } = await adminClient.query(createFixtureStockLocationDocument, {
            input: { name },
        });
        const storeIds = codes.filter(c => c !== DEFAULT).map(code => channel(code).id);
        if (storeIds.length) {
            await inGlobalContext(adminClient, () =>
                adminClient.query(assignFixtureStockLocationsToStoresDocument, {
                    input: { storeIds, stockLocationIds: [createStockLocation.id] },
                }),
            );
        }
    }

    for (const { name, permissions, channels: codes } of fixture.admins ?? []) {
        // A global Role, as v3 Roles were, which may be granted in every Store
        const { createRole } = await inGlobalContext(adminClient, () =>
            adminClient.query(createFixtureRoleDocument, {
                input: { code: name, description: name, permissions },
            }),
        );
        await inGlobalContext(adminClient, () =>
            adminClient.query(createFixtureAdministratorDocument, {
                input: {
                    firstName: name,
                    lastName: 'Admin',
                    emailAddress: `${name}@example.com`,
                    password: 'test',
                    roleAssignments: codes.map(code => ({
                        roleId: createRole.id,
                        scope: storeScope(channel(code).id),
                    })),
                },
            }),
        );
    }

    // Each Administrator has a user-and-channel setting of their own in their Channels
    for (const { name, channels: codes } of fixture.admins ?? []) {
        await adminClient.asUserWithCredentials(`${name}@example.com`, 'test');
        for (const code of codes) {
            await onChannel(code, () =>
                adminClient.query(setFixtureSettingsDocument, {
                    inputs: [{ key: 'fixture.tableFilters', value: { admin: name } }],
                }),
            );
        }
    }
    await adminClient.asSuperAdmin();

    for (const { name, permissions, channels: codes } of fixture.apiKeys ?? []) {
        const { createRole } = await inGlobalContext(adminClient, () =>
            adminClient.query(createFixtureRoleDocument, {
                input: { code: name, description: name, permissions },
            }),
        );
        const { createApiKey } = await onChannel(codes[0], () =>
            adminClient.query(createFixtureApiKeyDocument, {
                input: {
                    roleAssignments: codes.map(code => ({
                        roleId: createRole.id,
                        scope: storeScope(channel(code).id),
                    })),
                    translations: [{ languageCode: LanguageCode.en, name }],
                },
            }),
        );
        apiKeys[name] = createApiKey.apiKey;
    }

    // A channel-scoped and a user-and-channel-scoped settings entry in every Channel
    for (const code of Object.keys(channels)) {
        await onChannel(code, () =>
            adminClient.query(setFixtureSettingsDocument, {
                inputs: [
                    { key: 'fixture.theme', value: `${code}-theme` },
                    { key: 'fixture.tableFilters', value: { channel: code } },
                ],
            }),
        );
    }

    const customerIds: Record<string, string> = {};
    for (const { emailAddress, channel: code } of fixture.customers ?? []) {
        const { createCustomer } = await onChannel(code, () =>
            adminClient.query(createFixtureCustomerDocument, {
                input: { emailAddress, firstName: 'Test', lastName: 'Customer' },
                password: 'test',
            }),
        );
        if (!('id' in createCustomer)) {
            throw new Error(`Could not create customer ${emailAddress}`);
        }
        customerIds[`${code}/${emailAddress}`] = createCustomer.id;
    }
    for (const { name, members } of fixture.customerGroups ?? []) {
        await adminClient.query(createFixtureCustomerGroupDocument, {
            input: {
                name,
                customerIds: members.map(({ channel: code, emailAddress }) => {
                    const matches = (fixture.customers ?? []).filter(
                        c => c.channel === code && c.emailAddress === emailAddress,
                    );
                    if (matches.length !== 1) {
                        throw new Error(
                            `Expected one customer ${emailAddress} on channel ${code}, found ${matches.length}`,
                        );
                    }
                    return customerIds[`${code}/${emailAddress}`];
                }),
            },
        });
    }

    for (const { name, channels: codes } of fixture.collections ?? []) {
        // A global Collection, as v3 Collections were. v3 also assigned it to the default Channel.
        const { createCollection } = await inGlobalContext(adminClient, () =>
            adminClient.query(createFixtureCollectionDocument, {
                input: {
                    filters: [],
                    translations: [{ languageCode: LanguageCode.en, name, slug: name, description: '' }],
                },
            }),
        );
        await inGlobalContext(adminClient, () =>
            adminClient.query(listFixtureCollectionsInStoresDocument, {
                input: {
                    storeIds: [...new Set([DEFAULT, ...codes])].map(code => channel(code).id),
                    collectionIds: [createCollection.id],
                    status: 'LISTED',
                },
            }),
        );
    }

    for (const { name, channels: codes } of fixture.promotions ?? []) {
        const { createPromotion } = await adminClient.query(createFixturePromotionDocument, {
            input: {
                enabled: true,
                couponCode: name.toUpperCase(),
                conditions: [],
                actions: [
                    {
                        code: 'order_percentage_discount',
                        arguments: [{ name: 'discount', value: '10' }],
                    },
                ],
                translations: [{ languageCode: LanguageCode.en, name }],
            },
        });
        if (!('id' in createPromotion)) {
            throw new Error(`Could not create promotion ${name}`);
        }
        for (const code of codes.filter(c => c !== DEFAULT)) {
            await addV3ChannelRow(
                server.app.get(TransactionalConnection),
                Promotion,
                createPromotion.id,
                channel(code).id,
            );
        }
    }

    for (const { code, channels: codes } of fixture.shippingMethods ?? []) {
        const { createShippingMethod } = await adminClient.query(createFixtureShippingMethodDocument, {
            input: {
                code,
                fulfillmentHandler: 'manual-fulfillment',
                checker: {
                    code: 'default-shipping-eligibility-checker',
                    arguments: [{ name: 'orderMinimum', value: '0' }],
                },
                calculator: {
                    code: 'default-shipping-calculator',
                    arguments: [
                        { name: 'rate', value: '500' },
                        { name: 'includesTax', value: 'auto' },
                        { name: 'taxRate', value: '0' },
                    ],
                },
                translations: [{ languageCode: LanguageCode.en, name: code, description: '' }],
            },
        });
        for (const channelCode of codes.filter(c => c !== DEFAULT)) {
            await addV3ChannelRow(
                server.app.get(TransactionalConnection),
                ShippingMethod,
                createShippingMethod.id,
                channel(channelCode).id,
            );
        }
    }

    for (const { code, channels: codes } of fixture.paymentMethods ?? []) {
        const { createPaymentMethod } = await adminClient.query(createPaymentMethodDocument, {
            input: {
                code,
                enabled: true,
                handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                translations: [{ languageCode: LanguageCode.en, name: code, description: '' }],
            },
        });
        for (const channelCode of codes.filter(c => c !== DEFAULT)) {
            await addV3ChannelRow(
                server.app.get(TransactionalConnection),
                PaymentMethod,
                createPaymentMethod.id,
                channel(channelCode).id,
            );
        }
    }

    // A new Channel has no shipping or payment methods, so a Channel gets its own for the
    // orders which do not name existing ones.
    const orders = fixture.orders ?? [];
    for (const code of new Set(orders.map(o => o.channel))) {
        const channelOrders = orders.filter(o => o.channel === code);
        if (channelOrders.some(o => !o.shippingMethods)) {
            const { createShippingMethod } = await onChannel(code, () =>
                adminClient.query(createFixtureShippingMethodDocument, {
                    input: {
                        code: `${code}-shipping`,
                        fulfillmentHandler: 'manual-fulfillment',
                        checker: {
                            code: 'default-shipping-eligibility-checker',
                            arguments: [{ name: 'orderMinimum', value: '0' }],
                        },
                        calculator: {
                            code: 'default-shipping-calculator',
                            arguments: [
                                { name: 'rate', value: '500' },
                                { name: 'includesTax', value: 'auto' },
                                { name: 'taxRate', value: '0' },
                            ],
                        },
                        translations: [{ languageCode: LanguageCode.en, name: code, description: '' }],
                    },
                }),
            );
            // v3 also assigned every ShippingMethod to the default Channel
            if (code !== DEFAULT) {
                await addV3ChannelRow(
                    server.app.get(TransactionalConnection),
                    ShippingMethod,
                    createShippingMethod.id,
                    channel(DEFAULT).id,
                );
            }
        }
        if (channelOrders.some(o => !o.paymentMethod)) {
            const { createPaymentMethod } = await onChannel(code, () =>
                adminClient.query(createPaymentMethodDocument, {
                    input: {
                        code: `${code}-payment`,
                        enabled: true,
                        handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                        translations: [{ languageCode: LanguageCode.en, name: code, description: '' }],
                    },
                }),
            );
            // v3 also assigned every PaymentMethod to the default Channel
            if (code !== DEFAULT) {
                await addV3ChannelRow(
                    server.app.get(TransactionalConnection),
                    PaymentMethod,
                    createPaymentMethod.id,
                    channel(DEFAULT).id,
                );
            }
        }
    }

    // Each Promotion, ShippingMethod and PaymentMethod is in the Channel it was created in, the
    // Channel of its owner Store, before the owners are cleared below
    for (const entity of [Promotion, ShippingMethod, PaymentMethod]) {
        const owned = await dataSource.getRepository<{ id: ID; ownerStoreId?: ID | null }>(entity).find({
            where: { ownerStoreId: Not(IsNull()) },
        });
        for (const row of owned) {
            await addV3ChannelRow(dataSource, entity, row.id, row.ownerStoreId as ID);
        }
    }

    // A PaymentMethod without an owner, as v3 has it, can be used in every Store
    await server.app
        .get(TransactionalConnection)
        .rawConnection.createQueryBuilder()
        .update(PaymentMethod)
        .set({ ownerStoreId: null })
        .execute();

    // The Listings of the Sellers whose products the orders buy, in the Store of each order
    const sellerIds = new Map<string, string>();
    for (const order of orders) {
        for (const [slug, sellerCode] of Object.entries(order.sellers ?? {})) {
            const key = `${order.channel}:${sellerCode}:${slug}`;
            if (sellerCode && !sellerIds.has(key)) {
                // The Seller of the seller Channel, from its row in the v3 table
                const { sellerId: channelSellerId } = await dataSource
                    .getRepository(V3ChannelEntity)
                    .findOneByOrFail({ code: sellerCode });
                if (channelSellerId == null) {
                    throw new Error(`The Channel ${sellerCode} has no Seller`);
                }
                // The Seller's price list and Listings are written in a global context
                const sellerId = await inGlobalContext(adminClient, () =>
                    listSellerOffers(server, adminClient, {
                        seller: { sellerId: `T_${String(channelSellerId)}` },
                        variantIds: [product(slug as ProductSlug).variants[0].id],
                        storeId: channel(order.channel).id,
                    }),
                );
                sellerIds.set(key, sellerId);
            }
        }
    }

    for (const [
        index,
        {
            channel: code,
            emailAddress,
            products: slugs,
            sellers = {},
            shippingMethods = [`${code}-shipping`],
            paymentMethod,
        },
    ] of orders.entries()) {
        shopClient.setSalesChannelToken(channel(code).token);
        await shopClient.asUserWithCredentials(emailAddress, 'test');
        // Logging in switches the client to the first Channel of the user
        shopClient.setSalesChannelToken(channel(code).token);
        for (const slug of slugs) {
            const sellerCode = sellers[slug];
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: product(slug).variants[0].id,
                quantity: 1,
                sellerId: sellerCode ? sellerIds.get(`${code}:${sellerCode}:${slug}`) : undefined,
            });
        }
        await shopClient.query(setShippingAddressDocument, {
            input: {
                streetLine1: '1 Test Street',
                countryCode: zoneCountry[fixture.channels?.find(c => c.code === code)?.zone ?? 'Europe'],
            },
        });
        // v4 offers a ShippingMethod only in the Store which owns it, so a method of several
        // Channels moves to the Store of the order. The owners are cleared below, as v3 has them.
        await server.app
            .get(TransactionalConnection)
            .rawConnection.createQueryBuilder()
            .update(ShippingMethod)
            .set({ ownerStoreId: channel(code).id.replace(/^T_/, '') })
            .where({ code: In(shippingMethods), ownerSellerId: IsNull() })
            .execute();
        const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
        const shippingMethodIds = shippingMethods.map(methodCode => {
            const matches = eligibleShippingMethods.filter(m => m.code === methodCode);
            if (matches.length !== 1) {
                throw new Error(
                    `Expected one eligible shipping method ${methodCode}, found ${matches.length}`,
                );
            }
            return matches[0].id;
        });
        await shopClient.query(setShippingMethodDocument, {
            shippingMethods: shippingMethodIds.map(shippingMethodId => ({ shippingMethodId })),
        });
        await shopClient.query(transitionToStateDocument, { state: 'ArrangingPayment' });
        const { addPaymentToOrder } = await shopClient.query(addPaymentDocument, {
            input: { method: paymentMethod ?? `${code}-payment`, metadata: {} },
        });
        if (!('state' in addPaymentToOrder) || addPaymentToOrder.state !== 'PaymentSettled') {
            throw new Error(
                `Could not place an order on channel ${code}: ${JSON.stringify(addPaymentToOrder)}`,
            );
        }
        const idStrategy = server.app.get(ConfigService).entityOptions.entityIdStrategy;
        await fixOrderCodes(
            server.app.get(TransactionalConnection),
            idStrategy ? idStrategy.decodeId(addPaymentToOrder.id) : addPaymentToOrder.id,
            `ORDER-${String(index + 1).padStart(2, '0')}`,
        );
        await shopClient.asAnonymousUser();
    }
    // v3 rows have no owner, and each is offered in every Channel it is assigned to. The orders
    // above are placed first, because v4 offers a Promotion or ShippingMethod only in the Store
    // which owns it.
    for (const entity of [Promotion, ShippingMethod]) {
        await server.app
            .get(TransactionalConnection)
            .rawConnection.createQueryBuilder()
            .update(entity)
            .set({ ownerStoreId: null })
            .execute();
    }

    shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    await writeV3OrderChannelRows(dataSource);
    await rewindSellersToV3(dataSource);
    await rewindSettingsScopesToV3(dataSource);

    return { channels, apiKeys };
}

/**
 * Runs `fn` with the Admin API requests in a global context, which names no Store, as creating a
 * Store needs.
 */
async function inGlobalContext<T>(adminClient: LoadedFixture['adminClient'], fn: () => Promise<T>) {
    adminClient.setSalesChannelToken(null);
    try {
        return await fn();
    } finally {
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    }
}

/** An id as the Admin API gives it (`T_1`), as the database has it. */
function decodeId(id: string): string {
    return id.replace(/^T_/, '');
}

/** Inserts the rows, leaving out those which exist. */
async function insertRows(dataSource: DataSource, entity: new () => object, rows: object[]) {
    if (rows.length) {
        await dataSource.createQueryBuilder().insert().into(entity).values(rows).orIgnore().execute();
    }
}

/**
 * Adds the Products, with their variants, to the Store, with their base prices there at
 * `priceFactor` times their prices in the default Store, as the v3 assign mutation did.
 */
async function assignProductsToStore(
    server: LoadedFixture['server'],
    productIds: string[],
    storeId: string,
    priceFactor: number,
) {
    const ctx = await server.app.get(RequestContextService).create({
        apiType: 'admin',
        salesChannelToken: E2E_DEFAULT_SALES_CHANNEL_TOKEN,
    });
    const connection = server.app.get(TransactionalConnection);
    await connection.withTransaction(ctx, async transactionCtx => {
        const store = await connection.getRepository(transactionCtx, Store).findOneOrFail({
            where: { id: decodeId(storeId) },
        });
        await server.app
            .get(ProductService)
            .assignProductsToStore(transactionCtx, productIds.map(decodeId), store, { priceFactor });
    });
}

/**
 * Gives the settings entries of the fixture the scope keys of v3, `channel:<id>` and
 * `user:<id>:channel:<id>`, which `migrateSettingsStoreScopes()` rewrites.
 */
async function rewindSettingsScopesToV3(dataSource: DataSource) {
    const repository = dataSource.getRepository(SettingsStoreEntry);
    const entries = await repository.find({ where: { key: Like('fixture.%') } });
    for (const entry of entries) {
        const scope = entry.scope?.replace(/(^|:)store:/, '$1channel:');
        if (scope && scope !== entry.scope) {
            await repository.update(entry.id, { scope });
        }
    }
}

/**
 * Gives a placed order a fixed code, and each of its seller orders `<code>-<Seller name>`. The
 * codes of a fixture are then the same on every run, so that the migration rehearsal can compare
 * the orders with its committed baseline.
 */
async function fixOrderCodes(connection: TransactionalConnection, orderId: ID, code: string) {
    const manager = connection.rawConnection.manager;
    await manager.update(Order, { id: orderId }, { code });
    if ((await manager.count(Order, { where: { id: orderId, code } })) !== 1) {
        throw new Error(`Could not give the order ${String(orderId)} the code ${code}`);
    }
    const sellerOrders = await manager.find(Order, { where: { aggregateOrderId: orderId } });
    const sellerIds = sellerOrders.map(order => order.sellerId).filter((id): id is ID => id != null);
    const sellerNames = new Map(
        (sellerIds.length ? await manager.find(Seller, { where: { id: In(sellerIds) } }) : []).map(seller => [
            String(seller.id),
            seller.name,
        ]),
    );
    for (const sellerOrder of sellerOrders) {
        const sellerName = sellerNames.get(String(sellerOrder.sellerId));
        if (!sellerName) {
            throw new Error(`The seller order ${sellerOrder.code} of ${code} has no Seller`);
        }
        await manager.update(Order, { id: sellerOrder.id }, { code: `${code}-${sellerName}` });
    }
}

/**
 * Gives the data of the Sellers its v3 shape, once the orders are placed: v3 had no Listings or
 * price lists of Sellers, and the multivendor plugin created a Seller's warehouse and shipping
 * method in the default Channel and assigned them to the Seller's Channel as well.
 */
async function rewindSellersToV3(dataSource: DataSource) {
    const manager = dataSource.manager;
    await manager.createQueryBuilder().delete().from(Listing).where('sellerId IS NOT NULL').execute();
    const sellerLists = await manager.find(PriceList, { where: { ownerSellerId: Not(IsNull()) } });
    if (sellerLists.length) {
        const listIds = sellerLists.map(list => list.id);
        await manager.delete(PriceListEntry, { priceListId: In(listIds) });
        await manager.delete(PriceList, { id: In(listIds) });
    }
    const channelsOfSeller = (sellerId: ID | null | undefined) =>
        manager.find(V3ChannelEntity, { where: { sellerId: sellerId ?? IsNull() } });
    // v3 assigned them to the default Channel as well
    const channelsOfSellerAndDefault = async (sellerId: ID | null | undefined) => [
        ...(await channelsOfSeller(sellerId)),
        ...(await manager.find(V3ChannelEntity, { where: { code: V3_DEFAULT_CHANNEL_CODE } })),
    ];
    const sellerLocations = await manager.find(StockLocation, { where: { ownerSellerId: Not(IsNull()) } });
    for (const location of sellerLocations) {
        const sellerChannels = await channelsOfSellerAndDefault(location.ownerSellerId);
        await manager
            .createQueryBuilder()
            .update(StockLocation)
            .set({ ownerSellerId: null, ownerStoreId: 1 })
            .where({ id: location.id })
            .execute();
        // The Store of a Channel has the Channel's id
        await insertRows(
            dataSource,
            StockLocationStore,
            sellerChannels.map(c => ({ stockLocationId: location.id, storeId: c.id })),
        );
    }
    // v3 also put a seller Order in the Channels of its Seller
    const sellerOrders = await manager.find(Order, { where: { sellerId: Not(IsNull()) } });
    for (const order of sellerOrders) {
        await insertRows(
            dataSource,
            V3OrderChannel,
            (await channelsOfSeller(order.sellerId)).map(c => ({ orderId: order.id, channelId: c.id })),
        );
    }
    // v3 had no owners of shipping methods (see above), and no availableToSellers
    const sellerMethods = await manager.find(ShippingMethod, { where: { ownerSellerId: Not(IsNull()) } });
    for (const method of sellerMethods) {
        const sellerChannels = await channelsOfSellerAndDefault(method.ownerSellerId);
        await manager
            .createQueryBuilder()
            .update(ShippingMethod)
            .set({ ownerSellerId: null, ownerStoreId: null, availableToSellers: false })
            .where({ id: method.id })
            .execute();
        await insertRows(
            dataSource,
            V3ShippingMethodChannel,
            sellerChannels.map(c => ({ shippingMethodId: method.id, channelId: c.id })),
        );
    }
}
