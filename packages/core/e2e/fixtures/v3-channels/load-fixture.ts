/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import {
    Collection,
    CollectionStore,
    ConfigService,
    ID,
    Listing,
    mergeConfig,
    PaymentMethod,
    PriceList,
    PriceListEntry,
    Product,
    ProductStore,
    ProductVariant,
    Promotion,
    SettingsStoreScopes,
    ShippingMethod,
    StockLocation,
    TransactionalConnection,
    VendureConfig,
} from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { In, IsNull, Not, QueryRunner, Table } from 'typeorm';
import { expect } from 'vitest';

import { initialData } from '../../../../../e2e-common/e2e-initial-data';
import {
    testAssignStockLocationToChannelDocument,
    testCreateStockLocationDocument,
} from '../../graphql/admin-definitions';
import {
    assignCollectionsToChannelDocument,
    assignProductToChannelDocument,
    createAdministratorDocument,
    createCollectionDocument,
    createCustomerDocument,
    createCustomerGroupDocument,
    createPromotionDocument,
    createRoleDocument,
    createShippingMethodDocument,
    setSettingsStoreValuesDocument,
    updateProductVariantsDocument,
} from '../../graphql/shared-definitions';
import {
    addItemToOrderDocument,
    addPaymentDocument,
    getEligibleShippingMethodsDocument,
    setShippingAddressDocument,
    setShippingMethodDocument,
    transitionToStateDocument,
} from '../../graphql/shop-definitions';
import { storeScope } from '../../utils/role-scope';
import { listSellerOffers } from '../../utils/seller-offers';
import { testSuccessfulPaymentMethod } from '../test-payment-methods';

import {
    createFixtureApiKeyDocument,
    createFixtureCustomerPoolDocument,
    createPaymentMethodDocument,
    getFixtureFacetsDocument,
    getFixtureProductsDocument,
    getFixtureZonesDocument,
} from './fixture-definitions';
import { DEFAULT, FixtureDefinition, LoadedFixture, ProductSlug } from './types';

const zonedCountries = [
    { name: 'Germany', code: 'DE', zone: 'Germany' },
    { name: 'Switzerland', code: 'CH', zone: 'Switzerland' },
];

/**
 * Starts a test server with the data of the given fixture, and returns it. The data is built
 * with the Channel API, so that it has the shape of a multi-channel installation of Vendure v3.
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
    );
    await env.server.init({
        initialData: { ...initialData, countries: [...initialData.countries, ...zonedCountries] },
        productsCsvPath: path.join(__dirname, 'products.csv'),
        customerCount: 0,
        databaseName: `fixture_${path.basename(expect.getState().testPath ?? '', '.e2e-spec.ts')}_${fixture.name}`,
    });
    try {
        await assignCatalogToDefaultStore(env.server.app.get(TransactionalConnection));
        return { ...env, ...(await buildFixture(fixture, env)) };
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
        [DEFAULT]: { id: 'T_1', token: E2E_DEFAULT_CHANNEL_TOKEN },
    };
    const channel = (code: string) => {
        const result = channels[code];
        if (!result) {
            throw new Error(`The fixture "${fixture.name}" has no channel "${code}"`);
        }
        return result;
    };
    /** Runs the Admin API requests of `fn` with the token of the given Channel. */
    async function onChannel<T>(code: string, fn: () => Promise<T>): Promise<T> {
        adminClient.setChannelToken(channel(code).token);
        try {
            return await fn();
        } finally {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        }
    }

    const idStrategy = server.app.get(ConfigService).entityOptions.entityIdStrategy;
    const decode = (id: ID): ID => idStrategy.decodeId(String(id));

    await adminClient.asSuperAdmin();
    const { products } = await adminClient.query(getFixtureProductsDocument);
    const product = (slug: ProductSlug) => products.items.find(p => p.slug === slug)!;
    const { zones } = await adminClient.query(getFixtureZonesDocument);
    const zoneId = (name: string) => zones.items.find(z => z.name === name)!.id;

    for (const c of (await fixture.setup?.({ adminClient, shopClient })) ?? []) {
        channels[c.code] = { id: c.id, token: c.token, sellerId: c.sellerId };
    }
    // setup() may change the session of the client
    await adminClient.asSuperAdmin();

    const poolIds: Record<string, string> = {};
    adminClient.setChannelToken(null);
    for (const c of fixture.channels ?? []) {
        if (c.customerPool && !poolIds[c.customerPool]) {
            const { createCustomerPool } = await adminClient.query(createFixtureCustomerPoolDocument, {
                code: c.customerPool,
            });
            poolIds[c.customerPool] = createCustomerPool.id;
        }
        const currencyCode = c.currencyCode ?? CurrencyCode.USD;
        const extraCurrencies = Object.entries(c.extraCurrencies ?? {}) as Array<[CurrencyCode, number]>;
        const token = `${c.code}-token`;
        const createdStore = await createStore(adminClient, {
            code: c.code,
            token,
            defaultLanguageCode: LanguageCode.en,
            currencyCode,
            availableCurrencyCodes: [currencyCode, ...extraCurrencies.map(([code]) => code)],
            // Unlike the default Channel, so that a migration has to handle both settings.
            // Their prices are then gross prices.
            pricesIncludeTax: true,
            defaultShippingZoneId: zoneId(c.zone ?? 'Europe'),
            defaultTaxZoneId: zoneId(c.zone ?? 'Europe'),
            customerPoolId: c.customerPool ? poolIds[c.customerPool] : undefined,
        });
        channels[c.code] = { id: createdStore.storeId, token: createdStore.token };
    }
    adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

    const assignments = [
        ...(fixture.channels ?? []).map(c => ({ ...c, channel: c.code })),
        ...(fixture.productAssignments ?? []),
    ];
    for (const { channel: code, products: slugs, priceFactor } of assignments) {
        await adminClient.query(assignProductToChannelDocument, {
            input: {
                channelId: channel(code).id,
                productIds: slugs.map(slug => product(slug).id),
                priceFactor: priceFactor ?? 1,
            },
        });
    }

    // Track legacy v3 join-table rows for entities whose v4 API no longer maintains *_channels_channel
    const facetChannels: Array<[ID, ID]> = [];
    const facetValueChannels: Array<[ID, ID]> = [];
    const { facets } = await adminClient.query(getFixtureFacetsDocument);
    for (const { channel: code, products: slugs } of assignments) {
        const valueIds = slugs.flatMap(slug => product(slug).facetValues.map(v => v.id));
        const chId = decode(channel(code).id);
        for (const f of facets.items.filter(facet => facet.values.some(v => valueIds.includes(v.id)))) {
            facetChannels.push([decode(f.id), chId]);
            for (const v of f.values) {
                facetValueChannels.push([decode(v.id), chId]);
            }
        }
    }

    for (const c of fixture.channels ?? []) {
        for (const [currencyCode, factor] of Object.entries(c.extraCurrencies ?? {})) {
            await onChannel(c.code, () =>
                adminClient.query(updateProductVariantsDocument, {
                    input: c.products.flatMap(slug =>
                        product(slug).variants.map(v => ({
                            id: v.id,
                            prices: [
                                {
                                    currencyCode: currencyCode as CurrencyCode,
                                    price: Math.round(v.priceWithTax * factor),
                                },
                            ],
                        })),
                    ),
                }),
            );
        }
    }

    for (const { name, channels: codes } of fixture.stockLocations ?? []) {
        const { createStockLocation } = await adminClient.query(testCreateStockLocationDocument, {
            input: { name },
        });
        for (const code of codes.filter(c => c !== DEFAULT)) {
            await adminClient.query(testAssignStockLocationToChannelDocument, {
                input: { channelId: channel(code).id, stockLocationIds: [createStockLocation.id] },
            });
        }
    }

    adminClient.setChannelToken(null);
    for (const { name, permissions, channels: codes } of fixture.admins ?? []) {
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: { code: name, description: name, permissions },
        });
        await adminClient.query(createAdministratorDocument, {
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
        });
    }
    adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

    // Each Administrator has a user-and-channel setting of their own in their Channels
    for (const { name, channels: codes } of fixture.admins ?? []) {
        await adminClient.asUserWithCredentials(`${name}@example.com`, 'test');
        for (const code of codes) {
            await onChannel(code, () =>
                adminClient.query(setSettingsStoreValuesDocument, {
                    inputs: [{ key: 'fixture.tableFilters', value: { admin: name } }],
                }),
            );
        }
    }
    await adminClient.asSuperAdmin();

    for (const { name, permissions, channels: codes } of fixture.apiKeys ?? []) {
        adminClient.setChannelToken(null);
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: { code: name, description: name, permissions },
        });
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
            adminClient.query(setSettingsStoreValuesDocument, {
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
            adminClient.query(createCustomerDocument, {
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
        await adminClient.query(createCustomerGroupDocument, {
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
        const { createCollection } = await adminClient.query(createCollectionDocument, {
            input: {
                filters: [],
                translations: [{ languageCode: LanguageCode.en, name, slug: name, description: '' }],
            },
        });
        for (const code of codes.filter(c => c !== DEFAULT)) {
            await adminClient.query(assignCollectionsToChannelDocument, {
                input: { channelId: channel(code).id, collectionIds: [createCollection.id] },
            });
        }
    }

    const promotionChannels: Array<[ID, ID]> = [];
    for (const { name, channels: codes } of fixture.promotions ?? []) {
        const { createPromotion } = await adminClient.query(createPromotionDocument, {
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
        const promoId = decode(createPromotion.id);
        for (const code of codes) {
            promotionChannels.push([promoId, decode(channel(code).id)]);
        }
    }

    // A new Channel has no shipping or payment methods, so a Channel gets its own for the
    // orders which do not name existing ones.
    const shippingMethodChannels: Array<[ID, ID]> = [];
    const paymentMethodChannels: Array<[ID, ID]> = [];
    const orders = fixture.orders ?? [];
    for (const code of new Set(orders.map(o => o.channel))) {
        const channelOrders = orders.filter(o => o.channel === code);
        const chId = decode(channel(code).id);
        if (channelOrders.some(o => !o.shippingMethods)) {
            const { createShippingMethod } = await onChannel(code, () =>
                adminClient.query(createShippingMethodDocument, {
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
            shippingMethodChannels.push([decode(createShippingMethod.id), chId]);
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
            paymentMethodChannels.push([decode(createPaymentMethod.id), chId]);
        }
    }

    // v3 rows have no owner, and each is offered in every Channel it is assigned to
    for (const entity of [PaymentMethod, Promotion, ShippingMethod]) {
        await server.app
            .get(TransactionalConnection)
            .rawConnection.createQueryBuilder()
            .update(entity)
            .set({ ownerStoreId: null })
            .execute();
    }

    // The Listings of the Sellers whose products the orders buy, in the Store of each order
    const sellerIds = new Map<string, string>();
    adminClient.setChannelToken(null);
    for (const order of orders) {
        for (const [slug, sellerCode] of Object.entries(order.sellers ?? {})) {
            const key = `${order.channel}:${sellerCode}:${slug}`;
            if (sellerCode && !sellerIds.has(key)) {
                const sellerId = await listSellerOffers(server, adminClient, {
                    seller: { sellerId: channel(sellerCode).sellerId! },
                    variantIds: [product(slug as ProductSlug).variants[0].id],
                    storeId: channel(order.channel).id,
                });
                sellerIds.set(key, sellerId);
            }
        }
    }
    adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

    for (const {
        channel: code,
        emailAddress,
        products: slugs,
        sellers = {},
        shippingMethods = [`${code}-shipping`],
        paymentMethod,
    } of orders) {
        shopClient.setChannelToken(channel(code).token);
        await shopClient.asUserWithCredentials(emailAddress, 'test');
        // Logging in switches the client to the first Channel of the user
        shopClient.setChannelToken(channel(code).token);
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
        await shopClient.query(setShippingMethodDocument, { id: shippingMethodIds });
        await shopClient.query(transitionToStateDocument, { state: 'ArrangingPayment' });
        const { addPaymentToOrder } = await shopClient.query(addPaymentDocument, {
            input: { method: paymentMethod ?? `${code}-payment`, metadata: {} },
        });
        if (!('state' in addPaymentToOrder) || addPaymentToOrder.state !== 'PaymentSettled') {
            throw new Error(
                `Could not place an order on channel ${code}: ${JSON.stringify(addPaymentToOrder)}`,
            );
        }
        await shopClient.asAnonymousUser();
    }
    shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    const connection = server.app.get(TransactionalConnection);
    await createV3LegacyTables(connection, {
        decode,
        channels,
        assignments: assignments.map(a => ({
            channelId: decode(channel(a.channel).id),
            productIds: a.products.map(slug => decode(product(slug).id)),
        })),
        facetChannels,
        facetValueChannels,
        promotionChannels,
        shippingMethodChannels,
        paymentMethodChannels,
        explicitOrderPaymentMethods: orders
            .filter(o => o.paymentMethod && o.channel !== DEFAULT)
            .map(o => ({ code: o.paymentMethod!, channelId: decode(channel(o.channel).id) })),
    });
    await rewindSellersToV3(connection);

    return { channels, apiKeys };
}

interface LegacyTableInputs {
    decode: (id: ID) => ID;
    channels: LoadedFixture['channels'];
    assignments: Array<{ channelId: ID; productIds: ID[] }>;
    facetChannels: Array<[ID, ID]>;
    facetValueChannels: Array<[ID, ID]>;
    promotionChannels: Array<[ID, ID]>;
    shippingMethodChannels: Array<[ID, ID]>;
    paymentMethodChannels: Array<[ID, ID]>;
    explicitOrderPaymentMethods: Array<{ code: string; channelId: ID }>;
}

/**
 * Populates the legacy v3 `channel` table and `*_channels_channel` join tables via raw SQL
 * so v3->v4 migration helpers and rehearsal tests operate against an authentic v3 schema.
 */
async function createV3LegacyTables(
    connection: TransactionalConnection,
    inputs: LegacyTableInputs,
): Promise<void> {
    const raw = connection.rawConnection;
    const queryRunner = raw.createQueryRunner();
    const esc = (name: string) => raw.driver.escape(name);
    const dateType = raw.options.type === 'postgres' ? 'timestamp' : 'datetime';
    const idType = (await queryRunner.getTable('store'))?.findColumnByName('id')?.type ?? 'integer';
    const boolType = raw.options.type === 'postgres' ? 'boolean' : 'tinyint';
    try {
        await createLegacyChannelTable(queryRunner, idType, dateType, boolType);
        await populateLegacyChannels(queryRunner, esc, inputs);

        const defaultChannelId = inputs.decode(inputs.channels[DEFAULT].id);
        const createJoin = async (name: string, leftCol: string) => {
            if (!(await queryRunner.hasTable(name))) {
                await queryRunner.createTable(
                    new Table({
                        name,
                        columns: [
                            { name: leftCol, type: idType, isPrimary: true },
                            { name: 'channelId', type: idType, isPrimary: true },
                        ],
                    }),
                );
            }
        };
        const insertPairs = async (name: string, leftCol: string, pairs: Array<[ID, ID]>) => {
            const seen = new Set<string>();
            const unique: Array<[ID, ID]> = [];
            for (const [l, r] of pairs) {
                const key = `${String(l)}:${String(r)}`;
                if (!seen.has(key)) {
                    seen.add(key);
                    unique.push([l, r]);
                }
            }
            if (unique.length) {
                await queryRunner.manager
                    .createQueryBuilder()
                    .insert()
                    .into(name, [leftCol, 'channelId'])
                    .values(unique.map(([leftId, channelId]) => ({ [leftCol]: leftId, channelId })))
                    .execute();
            }
        };
        const allIds = async (table: string, where = ''): Promise<ID[]> => {
            const rows: Array<{ id: ID }> = await queryRunner.query(
                `SELECT ${esc('id')} AS ${esc('id')} FROM ${esc(table)} ${where}`,
            );
            return rows.map(r => r.id);
        };

        // 1. order_channels_channel
        await createJoin('order_channels_channel', 'orderId');
        const channelRows: Array<{ id: ID; code: string; sellerId: ID | null }> = await queryRunner.query(
            `SELECT ${esc('id')} AS ${esc('id')}, ${esc('code')} AS ${esc('code')}, ${esc('sellerId')} AS ${esc('sellerId')} FROM ${esc('channel')}`,
        );
        const sellerChannelBySellerId = new Map<string, ID>();
        for (const ch of channelRows) {
            if (ch.code !== DEFAULT_CHANNEL_CODE && ch.sellerId != null) {
                sellerChannelBySellerId.set(String(ch.sellerId), ch.id);
            }
        }
        const orderRows: Array<{ id: ID; type: string; storeId: ID | null; sellerId: ID | null }> =
            await queryRunner.query(
                `SELECT ${esc('id')} AS ${esc('id')}, ${esc('type')} AS ${esc('type')}, ${esc('storeId')} AS ${esc('storeId')}, ${esc('sellerId')} AS ${esc('sellerId')} FROM ${esc('order')}`,
            );
        const orderPairs: Array<[ID, ID]> = [];
        for (const o of orderRows) {
            orderPairs.push([o.id, defaultChannelId]);
            if (o.type === 'Seller' && o.sellerId != null) {
                const sellerChId = sellerChannelBySellerId.get(String(o.sellerId));
                if (sellerChId != null) {
                    orderPairs.push([o.id, sellerChId]);
                }
            } else if (o.storeId != null) {
                orderPairs.push([o.id, o.storeId]);
            }
        }
        await insertPairs('order_channels_channel', 'orderId', orderPairs);

        // 2. stock_location_channels_channel (non-seller locations; seller locations added in rewindSellersToV3)
        await createJoin('stock_location_channels_channel', 'stockLocationId');
        const nonSellerLocs = await allIds('stock_location', `WHERE ${esc('ownerSellerId')} IS NULL`);
        const locStoreRows: Array<{ stockLocationId: ID; storeId: ID }> = await queryRunner.query(
            `SELECT ${esc('stockLocationId')} AS ${esc('stockLocationId')}, ${esc('storeId')} AS ${esc('storeId')} FROM ${esc('stock_location_store')}`,
        );
        const nonSellerLocSet = new Set(nonSellerLocs.map(String));
        await insertPairs('stock_location_channels_channel', 'stockLocationId', [
            ...nonSellerLocs.map((id): [ID, ID] => [id, defaultChannelId]),
            ...locStoreRows
                .filter(r => nonSellerLocSet.has(String(r.stockLocationId)))
                .map((r): [ID, ID] => [r.stockLocationId, r.storeId]),
        ]);

        // 3. shipping_method_channels_channel (non-seller methods; seller methods added in rewindSellersToV3)
        await createJoin('shipping_method_channels_channel', 'shippingMethodId');
        const nonSellerShipping = await allIds('shipping_method', `WHERE ${esc('ownerSellerId')} IS NULL`);
        await insertPairs('shipping_method_channels_channel', 'shippingMethodId', [
            ...nonSellerShipping.map((id): [ID, ID] => [id, defaultChannelId]),
            ...inputs.shippingMethodChannels,
        ]);

        // 4. payment_method_channels_channel
        await createJoin('payment_method_channels_channel', 'paymentMethodId');
        const allPaymentMethods: Array<{ id: ID; code: string }> = await queryRunner.query(
            `SELECT ${esc('id')} AS ${esc('id')}, ${esc('code')} AS ${esc('code')} FROM ${esc('payment_method')}`,
        );
        const explicitPaymentPairs: Array<[ID, ID]> = [];
        for (const { code, channelId } of inputs.explicitOrderPaymentMethods) {
            const pm = allPaymentMethods.find(m => m.code === code);
            if (pm) {
                explicitPaymentPairs.push([pm.id, channelId]);
            }
        }
        await insertPairs('payment_method_channels_channel', 'paymentMethodId', [
            ...allPaymentMethods.map((m): [ID, ID] => [m.id, defaultChannelId]),
            ...inputs.paymentMethodChannels,
            ...explicitPaymentPairs,
        ]);

        // 5. promotion_channels_channel
        await createJoin('promotion_channels_channel', 'promotionId');
        const allPromotions = await allIds('promotion');
        await insertPairs('promotion_channels_channel', 'promotionId', [
            ...allPromotions.map((id): [ID, ID] => [id, defaultChannelId]),
            ...inputs.promotionChannels,
        ]);

        // 6. facet_channels_channel & facet_value_channels_channel
        await createJoin('facet_channels_channel', 'facetId');
        await createJoin('facet_value_channels_channel', 'facetValueId');
        const allFacets = await allIds('facet');
        const allFacetValues = await allIds('facet_value');
        await insertPairs('facet_channels_channel', 'facetId', [
            ...allFacets.map((id): [ID, ID] => [id, defaultChannelId]),
            ...inputs.facetChannels,
        ]);
        await insertPairs('facet_value_channels_channel', 'facetValueId', [
            ...allFacetValues.map((id): [ID, ID] => [id, defaultChannelId]),
            ...inputs.facetValueChannels,
        ]);

        // 7. asset_channels_channel
        await createJoin('asset_channels_channel', 'assetId');
        const allAssets = await allIds('asset');
        const assetPairs: Array<[ID, ID]> = allAssets.map(id => [id, defaultChannelId]);
        for (const { channelId, productIds } of inputs.assignments) {
            if (!productIds.length) {
                continue;
            }
            const prodAssets1 = await queryRunner.manager
                .createQueryBuilder()
                .select(`pa.${esc('assetId')}`, 'assetId')
                .from('product_asset', 'pa')
                .where(`pa.${esc('productId')} IN (:...ids)`, { ids: productIds })
                .getRawMany<{ assetId: ID }>();
            const prodAssets2 = await queryRunner.manager
                .createQueryBuilder()
                .select(`p.${esc('featuredAssetId')}`, 'assetId')
                .from('product', 'p')
                .where(`p.${esc('id')} IN (:...ids) AND p.${esc('featuredAssetId')} IS NOT NULL`, {
                    ids: productIds,
                })
                .getRawMany<{ assetId: ID }>();
            const prodAssets3 = await queryRunner.manager
                .createQueryBuilder()
                .select(`pva.${esc('assetId')}`, 'assetId')
                .from('product_variant_asset', 'pva')
                .innerJoin('product_variant', 'pv', `pv.${esc('id')} = pva.${esc('productVariantId')}`)
                .where(`pv.${esc('productId')} IN (:...ids)`, { ids: productIds })
                .getRawMany<{ assetId: ID }>();
            const prodAssets4 = await queryRunner.manager
                .createQueryBuilder()
                .select(`pv.${esc('featuredAssetId')}`, 'assetId')
                .from('product_variant', 'pv')
                .where(`pv.${esc('productId')} IN (:...ids) AND pv.${esc('featuredAssetId')} IS NOT NULL`, {
                    ids: productIds,
                })
                .getRawMany<{ assetId: ID }>();
            for (const row of [...prodAssets1, ...prodAssets2, ...prodAssets3, ...prodAssets4]) {
                assetPairs.push([row.assetId, channelId]);
            }
        }
        await insertPairs('asset_channels_channel', 'assetId', assetPairs);

        // 8. product_option_group_channels_channel
        await createJoin('product_option_group_channels_channel', 'productOptionGroupId');
        const allOptionGroups = await allIds('product_option_group');
        const optionGroupPairs: Array<[ID, ID]> = allOptionGroups.map(id => [id, defaultChannelId]);
        for (const { channelId, productIds } of inputs.assignments) {
            if (!productIds.length) {
                continue;
            }
            const groups = await queryRunner.manager
                .createQueryBuilder()
                .select(`pog.${esc('productOptionGroupId')}`, 'groupId')
                .from('product_option_groups_product_option_group', 'pog')
                .where(`pog.${esc('productId')} IN (:...ids)`, { ids: productIds })
                .getRawMany<{ groupId: ID }>();
            for (const row of groups) {
                optionGroupPairs.push([row.groupId, channelId]);
            }
        }
        await insertPairs('product_option_group_channels_channel', 'productOptionGroupId', optionGroupPairs);
    } finally {
        await queryRunner.release();
    }
}

async function createLegacyChannelTable(
    queryRunner: QueryRunner,
    idType: string,
    dateType: string,
    boolType: string,
): Promise<void> {
    if (await queryRunner.hasTable('channel')) {
        return;
    }
    await queryRunner.createTable(
        new Table({
            name: 'channel',
            columns: [
                { name: 'id', type: idType, isPrimary: true },
                { name: 'createdAt', type: dateType },
                { name: 'updatedAt', type: dateType },
                { name: 'code', type: 'varchar', length: '255', isUnique: true },
                { name: 'token', type: 'varchar', length: '255', isUnique: true },
                { name: 'description', type: 'varchar', length: '255', default: "''" },
                { name: 'defaultLanguageCode', type: 'varchar', length: '255' },
                { name: 'availableLanguageCodes', type: 'text', isNullable: true },
                { name: 'defaultCurrencyCode', type: 'varchar', length: '255' },
                { name: 'availableCurrencyCodes', type: 'text', isNullable: true },
                { name: 'pricesIncludeTax', type: boolType },
                { name: 'taxCountryCode', type: 'varchar', length: '255', isNullable: true },
                { name: 'trackInventory', type: boolType, default: boolType === 'boolean' ? 'true' : '1' },
                { name: 'outOfStockThreshold', type: 'integer', default: '0' },
                { name: 'defaultTaxZoneId', type: idType, isNullable: true },
                { name: 'defaultShippingZoneId', type: idType, isNullable: true },
                { name: 'sellerId', type: idType, isNullable: true },
            ],
        }),
    );
}

async function populateLegacyChannels(
    queryRunner: QueryRunner,
    esc: (name: string) => string,
    inputs: LegacyTableInputs,
): Promise<void> {
    const sellerIdByStoreId = new Map<string, ID>();
    for (const info of Object.values(inputs.channels)) {
        if (info.sellerId) {
            sellerIdByStoreId.set(String(inputs.decode(info.id)), inputs.decode(info.sellerId));
        }
    }
    const [defaultSeller]: Array<{ id: ID }> = await queryRunner.query(
        `SELECT ${esc('id')} AS ${esc('id')} FROM ${esc('seller')} ORDER BY ${esc('id')} ASC LIMIT 1`,
    );
    const stores: Array<{
        id: ID;
        createdAt: unknown;
        updatedAt: unknown;
        code: string;
        defaultMarketId: ID | null;
        defaultSalesChannelId: ID | null;
        trackInventory: boolean | number;
        outOfStockThreshold: number;
    }> = await queryRunner.query(
        `SELECT ${esc('id')} AS ${esc('id')}, ${esc('createdAt')} AS ${esc('createdAt')}, ${esc('updatedAt')} AS ${esc('updatedAt')},
                ${esc('code')} AS ${esc('code')}, ${esc('defaultMarketId')} AS ${esc('defaultMarketId')},
                ${esc('defaultSalesChannelId')} AS ${esc('defaultSalesChannelId')},
                ${esc('trackInventory')} AS ${esc('trackInventory')}, ${esc('outOfStockThreshold')} AS ${esc('outOfStockThreshold')}
         FROM ${esc('store')} ORDER BY ${esc('id')} ASC`,
    );
    const markets: Array<{
        id: ID;
        storeId: ID;
        currencyCode: string;
        defaultLanguageCode: string;
        availableLanguageCodes: string | null;
        pricesIncludeTax: boolean | number;
        taxCountryCode: string | null;
        defaultTaxZoneId: ID | null;
        defaultShippingZoneId: ID | null;
    }> = await queryRunner.query(
        `SELECT ${esc('id')} AS ${esc('id')}, ${esc('storeId')} AS ${esc('storeId')}, ${esc('currencyCode')} AS ${esc('currencyCode')},
                ${esc('defaultLanguageCode')} AS ${esc('defaultLanguageCode')}, ${esc('availableLanguageCodes')} AS ${esc('availableLanguageCodes')},
                ${esc('pricesIncludeTax')} AS ${esc('pricesIncludeTax')}, ${esc('taxCountryCode')} AS ${esc('taxCountryCode')},
                ${esc('defaultTaxZoneId')} AS ${esc('defaultTaxZoneId')}, ${esc('defaultShippingZoneId')} AS ${esc('defaultShippingZoneId')}
         FROM ${esc('market')} ORDER BY ${esc('id')} ASC`,
    );
    const salesChannels: Array<{ id: ID; storeId: ID; token: string }> = await queryRunner.query(
        `SELECT ${esc('id')} AS ${esc('id')}, ${esc('storeId')} AS ${esc('storeId')}, ${esc('token')} AS ${esc('token')}
         FROM ${esc('sales_channel')} ORDER BY ${esc('id')} ASC`,
    );

    const rows = stores.map(store => {
        const storeMarkets = markets.filter(m => String(m.storeId) === String(store.id));
        const defaultMarket =
            storeMarkets.find(m => String(m.id) === String(store.defaultMarketId)) ?? storeMarkets[0];
        const defaultSc =
            salesChannels.find(sc => String(sc.id) === String(store.defaultSalesChannelId)) ??
            salesChannels.find(sc => String(sc.storeId) === String(store.id));
        const currencies = [...new Set([defaultMarket.currencyCode, ...storeMarkets.map(m => m.currencyCode)])];
        return {
            id: store.id,
            createdAt: store.createdAt,
            updatedAt: store.updatedAt,
            code: store.code,
            token: defaultSc?.token ?? `${store.code}-token`,
            description: '',
            defaultLanguageCode: defaultMarket.defaultLanguageCode,
            availableLanguageCodes: defaultMarket.availableLanguageCodes ?? defaultMarket.defaultLanguageCode,
            defaultCurrencyCode: defaultMarket.currencyCode,
            availableCurrencyCodes: currencies.join(','),
            pricesIncludeTax: defaultMarket.pricesIncludeTax,
            taxCountryCode: defaultMarket.taxCountryCode ?? null,
            trackInventory: store.trackInventory,
            outOfStockThreshold: store.outOfStockThreshold,
            defaultTaxZoneId: defaultMarket.defaultTaxZoneId ?? null,
            defaultShippingZoneId: defaultMarket.defaultShippingZoneId ?? null,
            sellerId: sellerIdByStoreId.get(String(store.id)) ?? defaultSeller?.id ?? null,
        };
    });

    if (rows.length) {
        await queryRunner.manager
            .createQueryBuilder()
            .insert()
            .into('channel', Object.keys(rows[0]))
            .values(rows)
            .execute();
    }
}

/**
 * Gives the data of the Sellers its v3 shape, once the orders are placed: v3 had no Listings or
 * price lists of Sellers, and the multivendor plugin created a Seller's warehouse and shipping
 * method in the default Channel and assigned them to the Seller's Channel as well.
 */
async function rewindSellersToV3(connection: TransactionalConnection) {
    const raw = connection.rawConnection;
    const manager = raw.manager;
    const esc = (name: string) => raw.driver.escape(name);
    await manager.createQueryBuilder().delete().from(Listing).where('sellerId IS NOT NULL').execute();
    const sellerLists = await manager.find(PriceList, { where: { ownerSellerId: Not(IsNull()) } });
    if (sellerLists.length) {
        const listIds = sellerLists.map(list => list.id);
        await manager.delete(PriceListEntry, { priceListId: In(listIds) });
        await manager.delete(PriceList, { id: In(listIds) });
    }
    const channels: Array<{ id: ID; code: string; sellerId: ID | null }> = await raw.query(
        `SELECT ${esc('id')} AS ${esc('id')}, ${esc('code')} AS ${esc('code')}, ${esc('sellerId')} AS ${esc('sellerId')} FROM ${esc('channel')}`,
    );
    // v3 assigned them to the default Channel as well
    const channelIdsOfSeller = (sellerId: ID | null) =>
        channels
            .filter(
                c =>
                    c.code === DEFAULT_CHANNEL_CODE ||
                    (sellerId != null && String(c.sellerId) === String(sellerId)),
            )
            .map(c => c.id);
    const defaultChannelId = channels.find(c => c.code === DEFAULT_CHANNEL_CODE)?.id;
    const sellerLocations = await manager.find(StockLocation, { where: { ownerSellerId: Not(IsNull()) } });
    for (const location of sellerLocations) {
        const sellerChannelIds = channelIdsOfSeller(location.ownerSellerId);
        await manager
            .createQueryBuilder()
            .update(StockLocation)
            .set({ ownerSellerId: null, ownerStoreId: defaultChannelId ?? null })
            .where({ id: location.id })
            .execute();
        if (sellerChannelIds.length) {
            await manager
                .createQueryBuilder()
                .insert()
                .into('stock_location_channels_channel', ['stockLocationId', 'channelId'])
                .values(sellerChannelIds.map(channelId => ({ stockLocationId: location.id, channelId })))
                .execute();
        }
    }
    // v3 had no owners of shipping methods (see above), and no availableToSellers
    const sellerMethods = await manager.find(ShippingMethod, { where: { ownerSellerId: Not(IsNull()) } });
    for (const method of sellerMethods) {
        const sellerChannelIds = channelIdsOfSeller(method.ownerSellerId);
        await manager
            .createQueryBuilder()
            .update(ShippingMethod)
            .set({ ownerSellerId: null, ownerStoreId: null, availableToSellers: false })
            .where({ id: method.id })
            .execute();
        if (sellerChannelIds.length) {
            await manager
                .createQueryBuilder()
                .insert()
                .into('shipping_method_channels_channel', ['shippingMethodId', 'channelId'])
                .values(sellerChannelIds.map(channelId => ({ shippingMethodId: method.id, channelId })))
                .execute();
        }
    }
}
