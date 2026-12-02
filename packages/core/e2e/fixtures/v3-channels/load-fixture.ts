/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { mergeConfig, SettingsStoreScopes, VendureConfig } from '@vendure/core';
import { createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';

import { initialData } from '../../../../../e2e-common/e2e-initial-data';
import {
    testAssignStockLocationToChannelDocument,
    testCreateStockLocationDocument,
} from '../../graphql/admin-definitions';
import {
    assignCollectionsToChannelDocument,
    assignProductToChannelDocument,
    assignPromotionsToChannelDocument,
    createAdministratorDocument,
    createChannelDocument,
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
import { testSuccessfulPaymentMethod } from '../test-payment-methods';

import {
    createFixtureApiKeyDocument,
    createPaymentMethodDocument,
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
 * @param config the result of `testConfig()` of the calling spec file, which sets the port.
 * @param databasePrefix must be unique per spec file, so that two spec files which load the
 * same fixture do not share a database.
 */
export async function loadFixture(
    fixture: FixtureDefinition,
    config: Required<VendureConfig>,
    databasePrefix: string,
): Promise<LoadedFixture> {
    const env = createTestEnvironment(
        mergeConfig(
            mergeConfig(config, {
                paymentOptions: { paymentMethodHandlers: [testSuccessfulPaymentMethod] },
                settingsStoreFields: {
                    fixture: [
                        { name: 'theme', scope: SettingsStoreScopes.channel },
                        { name: 'tableFilters', scope: SettingsStoreScopes.userAndChannel },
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
        databaseName: `${databasePrefix}_${fixture.name}`,
    });
    try {
        const channels = await buildFixture(fixture, env);
        return { ...env, channels };
    } catch (e) {
        await env.server.destroy();
        throw e;
    }
}

async function buildFixture(
    fixture: FixtureDefinition,
    { adminClient, shopClient }: Pick<LoadedFixture, 'adminClient' | 'shopClient'>,
): Promise<LoadedFixture['channels']> {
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

    await adminClient.asSuperAdmin();
    const { products } = await adminClient.query(getFixtureProductsDocument);
    const product = (slug: ProductSlug) => products.items.find(p => p.slug === slug)!;
    const { zones } = await adminClient.query(getFixtureZonesDocument);
    const zoneId = (name: string) => zones.items.find(z => z.name === name)!.id;

    for (const c of (await fixture.setup?.({ adminClient, shopClient })) ?? []) {
        channels[c.code] = { id: c.id, token: c.token };
    }
    // setup() may change the session of the client
    await adminClient.asSuperAdmin();

    for (const c of fixture.channels ?? []) {
        const currencyCode = c.currencyCode ?? CurrencyCode.USD;
        const extraCurrencies = Object.entries(c.extraCurrencies ?? {}) as Array<[CurrencyCode, number]>;
        const token = `${c.code}-token`;
        const { createChannel } = await adminClient.query(createChannelDocument, {
            input: {
                code: c.code,
                token,
                // The Seller of the default Channel, as the v3 Admin UI preselects it
                sellerId: 'T_1',
                defaultLanguageCode: LanguageCode.en,
                defaultCurrencyCode: currencyCode,
                availableCurrencyCodes: [currencyCode, ...extraCurrencies.map(([code]) => code)],
                // Unlike the default Channel, so that a migration has to handle both settings.
                // Their prices are then gross prices.
                pricesIncludeTax: true,
                defaultShippingZoneId: zoneId(c.zone ?? 'Europe'),
                defaultTaxZoneId: zoneId(c.zone ?? 'Europe'),
            },
        });
        if (!('token' in createChannel)) {
            throw new Error(`Could not create channel ${c.code}`);
        }
        channels[c.code] = { id: createChannel.id, token };
    }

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
                roleAssignments: codes.map(code => ({ roleId: createRole.id, channelId: channel(code).id })),
            },
        });
    }

    for (const { name, permissions, channels: codes } of fixture.apiKeys ?? []) {
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: { code: name, description: name, permissions },
        });
        await onChannel(codes[0], () =>
            adminClient.query(createFixtureApiKeyDocument, {
                input: {
                    roleAssignments: codes.map(code => ({
                        roleId: createRole.id,
                        channelId: channel(code).id,
                    })),
                    translations: [{ languageCode: LanguageCode.en, name }],
                },
            }),
        );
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
        for (const code of codes.filter(c => c !== DEFAULT)) {
            await adminClient.query(assignPromotionsToChannelDocument, {
                input: { channelId: channel(code).id, promotionIds: [createPromotion.id] },
            });
        }
    }

    // A new Channel has no shipping or payment methods, so each Channel with orders gets its own.
    const orderChannels = new Set((fixture.orders ?? []).map(o => o.channel));
    for (const code of orderChannels) {
        await onChannel(code, async () => {
            await adminClient.query(createShippingMethodDocument, {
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
            });
            await adminClient.query(createPaymentMethodDocument, {
                input: {
                    code: `${code}-payment`,
                    enabled: true,
                    handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                    translations: [{ languageCode: LanguageCode.en, name: code, description: '' }],
                },
            });
        });
    }

    for (const { channel: code, emailAddress, products: slugs, paymentMethod } of fixture.orders ?? []) {
        shopClient.setChannelToken(channel(code).token);
        await shopClient.asUserWithCredentials(emailAddress, 'test');
        // Logging in switches the client to the first Channel of the user
        shopClient.setChannelToken(channel(code).token);
        for (const slug of slugs) {
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: product(slug).variants[0].id,
                quantity: 1,
            });
        }
        await shopClient.query(setShippingAddressDocument, {
            input: { streetLine1: '1 Test Street', countryCode: 'AT' },
        });
        const { eligibleShippingMethods } = await shopClient.query(getEligibleShippingMethodsDocument);
        const shippingMethod = eligibleShippingMethods.find(m => m.code === `${code}-shipping`);
        if (!shippingMethod) {
            throw new Error(`The shipping method ${code}-shipping is not eligible for the order`);
        }
        await shopClient.query(setShippingMethodDocument, {
            id: [shippingMethod.id],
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
        await shopClient.asAnonymousUser();
    }
    shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

    return channels;
}
