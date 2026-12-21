import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, SortOrder } from '@vendure/common/lib/generated-types';
import {
    AddressBasedTaxZoneStrategy,
    EventBus,
    Market,
    Order,
    OrderLine,
    RequestContext,
    Seller,
    ShippingLine,
    StockLocationStore,
    StoreReadinessCheck,
    StoreReadinessCheckInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
    TransactionalConnection,
    VendurePlugin,
} from '@vendure/core';
import {
    createMarket,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
} from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { testSuccessfulPaymentMethod } from './fixtures/test-payment-methods';
import { DEFAULT_STORE_CODE } from './utils/currency-market';
import { upsertPriceListEntries } from './utils/price-list-entries';
import { storeScope } from './utils/role-scope';

const SECOND_STORE_TOKEN = 'second-token';

/** Whether the check which the test plugin adds reports anything. */
let pluginCheckEnabled = false;

class PluginCheck implements StoreReadinessCheck {
    readonly name = 'test-plugin-check';

    check(_ctx: RequestContext, input: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
        if (!pluginCheckEnabled) {
            return Promise.resolve([]);
        }
        return Promise.resolve([
            {
                code: input.store ? 'test.store.plugin-finding' : 'test.shared.plugin-finding',
                severity: StoreReadinessSeverity.WARNING,
                message: input.store
                    ? `Store "${input.store.code}" was checked`
                    : 'The shared setup was checked',
                storeId: input.store?.id,
                entityType: input.store ? 'Store' : undefined,
                entityId: input.store?.id,
                fixes: [{ id: 'test.plugin-fix', input: { a: 1 }, description: 'A fix of the plugin' }],
            },
        ]);
    }
}

@VendurePlugin({
    configuration: config => {
        config.systemOptions.storeReadinessChecks = [
            ...(config.systemOptions.storeReadinessChecks ?? []),
            new PluginCheck(),
        ];
        return config;
    },
})
class ReadinessCheckPlugin {}

interface Finding {
    code: string;
    severity: 'ERROR' | 'WARNING';
    message: string;
    storeId: string | null;
    entityType: string | null;
    entityId: string | null;
    countryCode: string | null;
    taxCategoryId: string | null;
    fixes: Array<{ id: string; input: any; description: string }>;
    missingPrices: {
        storeId: string;
        marketId: string;
        marketCode: string;
        currencyCode: CurrencyCode;
        totalItems: number;
    } | null;
}

interface Report {
    ready: boolean;
    findings: Finding[];
}

const UPDATE_MARKET = gql`
    mutation ($input: UpdateMarketInput!) {
        updateMarket(input: $input) {
            id
        }
    }
`;

const DELETE_MARKET = gql`
    mutation ($id: ID!) {
        deleteMarket(id: $id) {
            result
        }
    }
`;

const STORE_READINESS = gql`
    query StoreReadiness($storeIds: [ID!]) {
        storeReadiness(storeIds: $storeIds) {
            ready
            findings {
                code
                severity
                message
                storeId
                entityType
                entityId
                countryCode
                taxCategoryId
                fixes {
                    id
                    input
                    description
                }
                missingPrices {
                    storeId
                    marketId
                    marketCode
                    currencyCode
                    totalItems
                }
            }
        }
    }
`;

const MISSING_PRICES = gql`
    query MissingPrices($marketId: ID!, $options: ProductVariantListOptions) {
        storeReadinessMissingPrices(marketId: $marketId, options: $options) {
            items {
                id
                sku
                name
            }
            totalItems
            storeId
            marketId
            marketCode
            currencyCode
        }
    }
`;

const CREATE_PRICE_LIST = gql`
    mutation ($input: CreatePriceListInput!) {
        createPriceList(input: $input) {
            id
        }
    }
`;

const DELETE_PRICE_LIST = gql`
    mutation ($id: ID!) {
        deletePriceList(id: $id) {
            result
        }
    }
`;

const CREATE_ROLE = gql`
    mutation ($input: CreateRoleInput!) {
        createRole(input: $input) {
            id
        }
    }
`;

const CREATE_ADMINISTRATOR = gql`
    mutation ($input: CreateAdministratorInput!) {
        createAdministrator(input: $input) {
            id
        }
    }
`;

describe('storeReadiness', () => {
    const config = testConfig();
    config.paymentOptions.paymentMethodHandlers = [testSuccessfulPaymentMethod];
    // The tax zone follows the address, so a zone's own rates decide the tax of orders to its countries.
    config.taxOptions.taxZoneStrategy = new AddressBasedTaxZoneStrategy();
    config.plugins = [...(config.plugins ?? []), ReadinessCheckPlugin];
    const { server, adminClient } = createTestEnvironment(config);

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 0,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function check(storeIds?: string[]): Promise<Report> {
        const result = await adminClient.query(STORE_READINESS, { storeIds });
        return result.storeReadiness;
    }

    function codes(report: Report): string[] {
        return report.findings.map(finding => finding.code);
    }

    it('reports a store without a payment method as not ready, with a fix', async () => {
        const report = await check();
        expect(report.ready).toBe(false);
        const finding = report.findings.find(f => f.code === 'store.no-payment-method');
        const { activeScope } = await adminClient.query(gql`
            query {
                activeScope {
                    store {
                        id
                    }
                }
            }
        `);
        const activeStore = activeScope.store;
        expect(finding).toMatchObject({ severity: 'ERROR', storeId: activeStore.id });
        expect(finding?.fixes.map(fix => fix.id)).toEqual([
            'payment-method.list-handlers',
            'payment-method.create',
        ]);
        expect(finding?.fixes[1].input.handler.code).toBe(testSuccessfulPaymentMethod.code);
    });

    it('reports the findings of a check that a plugin adds, after the core checks', async () => {
        pluginCheckEnabled = true;
        try {
            const report = await check();
            const shared = report.findings.find(f => f.code === 'test.shared.plugin-finding');
            expect(shared).toMatchObject({ storeId: null, severity: 'WARNING' });
            const perStore = report.findings.filter(f => f.code === 'test.store.plugin-finding');
            expect(perStore.length).toBeGreaterThan(0);
            for (const finding of perStore) {
                expect(finding).toMatchObject({ entityType: 'Store', entityId: finding.storeId });
                expect(finding.fixes).toEqual([
                    { id: 'test.plugin-fix', input: { a: 1 }, description: 'A fix of the plugin' },
                ]);
            }
            // The plugin's check runs after the core checks of the Store it reports on
            const firstPluginIndex = report.findings.findIndex(f => f.code === 'test.store.plugin-finding');
            const paymentIndex = report.findings.findIndex(
                f => f.code === 'store.no-payment-method' && f.storeId === perStore[0].storeId,
            );
            expect(paymentIndex).toBeGreaterThanOrEqual(0);
            expect(paymentIndex).toBeLessThan(firstPluginIndex);
        } finally {
            pluginCheckEnabled = false;
        }
    });

    it('translates the messages and fix descriptions of the core checks', async () => {
        const report = await check();
        const finding = report.findings.find(f => f.code === 'store.no-payment-method');
        expect(finding?.message).toMatch(
            /^Store ".+" has no enabled payment method, so no order can be paid\.$/,
        );
        expect(finding?.fixes[0].description).toBe(
            'See the payment handlers and the arguments each one takes.',
        );
    });

    it('warns about the default superadmin password without making the store not ready', async () => {
        const report = await check();
        expect(report.findings).toContainEqual(
            expect.objectContaining({ code: 'store.auth.default-superadmin-password', severity: 'WARNING' }),
        );
    });

    it('reports a seeded store with a payment method as ready', async () => {
        await adminClient.query(
            gql`
                mutation ($input: CreatePaymentMethodInput!) {
                    createPaymentMethod(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    code: 'test-payment',
                    enabled: true,
                    handler: { code: testSuccessfulPaymentMethod.code, arguments: [] },
                    translations: [{ languageCode: LanguageCode.en, name: 'Test payment' }],
                },
            },
        );
        const report = await check();
        expect(report.findings.filter(f => f.severity === 'ERROR')).toEqual([]);
        expect(report.ready).toBe(true);
    });

    it('writes no rows and publishes no events', async () => {
        const connection = server.app.get(TransactionalConnection);
        const count = () =>
            Promise.all(
                [Order, OrderLine, ShippingLine].map(entity =>
                    connection.rawConnection.getRepository(entity).count(),
                ),
            );
        const eventBus = server.app.get(EventBus);
        const publish = vi.spyOn(eventBus, 'publish');
        const before = await count();
        try {
            await check();
            expect(await count()).toEqual(before);
            expect(publish).not.toHaveBeenCalled();
        } finally {
            publish.mockRestore();
        }
    });

    it('reports a zone with no tax rate for the countries it covers', async () => {
        await adminClient.query(
            gql`
                mutation ($input: CreateCountryInput!) {
                    createCountry(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    code: 'NZ',
                    enabled: true,
                    translations: [{ languageCode: LanguageCode.en, name: 'New Zealand' }],
                },
            },
        );
        const { countries } = await adminClient.query(gql`
            query {
                countries(options: { filter: { code: { eq: "NZ" } } }) {
                    items {
                        id
                    }
                }
            }
        `);
        const { createZone } = await adminClient.query(
            gql`
                mutation ($input: CreateZoneInput!) {
                    createZone(input: $input) {
                        id
                    }
                }
            `,
            { input: { name: 'Pacific', memberIds: [countries.items[0].id] } },
        );

        const report = await check();
        const missing = report.findings.filter(
            f => f.code === 'store.tax.no-rate' && f.entityId === createZone.id,
        );
        // The fixture's variants all use one tax category.
        expect(missing).toHaveLength(1);
        expect(missing[0].message).toContain('orders to NZ');
        // The input of a fix is JSON, so its IDs are database IDs, not the encoded IDs the e2e ID
        // strategy gives the Admin API.
        const fixInput = missing[0].fixes[0].input;
        expect(missing[0]).toMatchObject({ entityType: 'Zone' });
        expect(missing[0].fixes[0].id).toBe('tax-rate.create');
        expect(`T_${String(fixInput.target.zoneId)}`).toBe(createZone.id);
        expect(`T_${String(fixInput.taxCategoryId)}`).toBe(missing[0].taxCategoryId);
        expect(report.ready).toBe(false);

        // A rate for the country alone is enough: the country rate applies inside the zone.
        await adminClient.query(
            gql`
                mutation ($input: CreateTaxRateInput!) {
                    createTaxRate(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    name: 'NZ rate',
                    value: 15,
                    enabled: true,
                    categoryId: missing[0].taxCategoryId,
                    regionId: countries.items[0].id,
                },
            },
        );
        const after = await check();
        expect(
            after.findings.some(
                f =>
                    f.code === 'store.tax.no-rate' &&
                    f.entityId === createZone.id &&
                    f.taxCategoryId === missing[0].taxCategoryId,
            ),
        ).toBe(false);
    });

    it('reports a tax-inclusive Market whose default tax zone has no zone rate for a tax category', async () => {
        const { activeScope } = await adminClient.query(gql`
            query {
                activeScope {
                    store {
                        id
                    }
                    market {
                        id
                        defaultTaxZone {
                            id
                            members {
                                id
                            }
                        }
                    }
                }
            }
        `);
        const activeStoreId = activeScope.store.id;
        const defaultMarketId = activeScope.market.id;
        const defaultTaxZone = activeScope.market.defaultTaxZone;
        const { createTaxCategory } = await adminClient.query(
            gql`
                mutation ($input: CreateTaxCategoryInput!) {
                    createTaxCategory(input: $input) {
                        id
                    }
                }
            `,
            { input: { name: 'Inclusive test' } },
        );
        const { productVariants } = await adminClient.query(gql`
            query {
                productVariants(options: { take: 1 }) {
                    items {
                        id
                        taxCategory {
                            id
                        }
                    }
                }
            }
        `);
        const variant = productVariants.items[0];
        const UPDATE_VARIANT = gql`
            mutation ($input: [UpdateProductVariantInput!]!) {
                updateProductVariants(input: $input) {
                    id
                }
            }
        `;
        const setPricesIncludeTax = (pricesIncludeTax: boolean) =>
            adminClient.query(UPDATE_MARKET, { input: { id: defaultMarketId, pricesIncludeTax } });
        const CREATE_TAX_RATE = gql`
            mutation ($input: CreateTaxRateInput!) {
                createTaxRate(input: $input) {
                    id
                }
            }
        `;
        const createdRateIds: string[] = [];
        const createTaxRate = async (input: Record<string, unknown>) => {
            const { createTaxRate: rate } = await adminClient.query(CREATE_TAX_RATE, { input });
            createdRateIds.push(rate.id);
        };
        const inclusiveFindings = async () =>
            (await check()).findings.filter(
                f =>
                    f.code === 'store.tax.inclusive-rate-unknown' && f.taxCategoryId === createTaxCategory.id,
            );

        await adminClient.query(UPDATE_VARIANT, {
            input: [{ id: variant.id, taxCategoryId: createTaxCategory.id }],
        });
        try {
            // Prices that exclude tax need no rate on the default tax zone.
            expect(await inclusiveFindings()).toEqual([]);

            await setPricesIncludeTax(true);
            const report = await check();
            // The tax rate check leaves this zone to the tax-inclusive check, so the report has one
            // finding and one fix for it, not two zone rates to create.
            const forCategory = report.findings.filter(
                f => f.taxCategoryId === createTaxCategory.id && f.entityId === defaultTaxZone.id,
            );
            expect(forCategory.map(f => f.code)).toEqual(['store.tax.inclusive-rate-unknown']);
            const [finding] = forCategory;
            expect(finding).toMatchObject({
                severity: 'ERROR',
                storeId: activeStoreId,
                entityType: 'Zone',
                entityId: defaultTaxZone.id,
            });
            expect(finding.message).toContain('"Inclusive test"');
            expect(finding.message).toContain('orders with no address yet');
            expect(finding.message).toContain('are taxed at 0%');
            // The Market's tax country is set with updateMarket, which the message names, so the
            // only fix is the zone rate
            expect(finding.message).toContain('updateMarket');
            expect(finding.fixes.map(f => f.id)).toEqual(['tax-rate.create']);
            const fixInput = finding.fixes[0].input;
            expect(`T_${String(fixInput.target.zoneId)}`).toBe(defaultTaxZone.id);
            expect(`T_${String(fixInput.taxCategoryId)}`).toBe(createTaxCategory.id);

            // A country rate inside the default tax zone does not tell core which rate the price includes.
            await createTaxRate({
                name: 'Inclusive test country',
                value: 20,
                enabled: true,
                categoryId: createTaxCategory.id,
                regionId: defaultTaxZone.members[0].id,
            });
            expect(await inclusiveFindings()).toHaveLength(1);

            await createTaxRate({
                name: 'Inclusive test zone',
                value: 20,
                enabled: true,
                categoryId: createTaxCategory.id,
                zoneId: defaultTaxZone.id,
            });
            expect(await inclusiveFindings()).toEqual([]);
        } finally {
            await setPricesIncludeTax(false);
            await adminClient.query(UPDATE_VARIANT, {
                input: [{ id: variant.id, taxCategoryId: variant.taxCategory.id }],
            });
            for (const id of createdRateIds) {
                await adminClient.query(
                    gql`
                        mutation ($id: ID!) {
                            deleteTaxRate(id: $id) {
                                result
                            }
                        }
                    `,
                    { id },
                );
            }
            await adminClient.query(
                gql`
                    mutation ($id: ID!) {
                        deleteTaxCategory(id: $id) {
                            result
                        }
                    }
                `,
                { id: createTaxCategory.id },
            );
        }
    });

    it('reports a country that matches two zone rates as ambiguous', async () => {
        const { zones } = await adminClient.query(gql`
            query {
                zones {
                    items {
                        id
                        name
                        members {
                            id
                            code
                        }
                    }
                }
            }
        `);
        const europe = zones.items.find((zone: any) => zone.name === 'Europe');
        const austria = europe.members.find((member: any) => member.code === 'AT');
        const { createZone } = await adminClient.query(
            gql`
                mutation ($input: CreateZoneInput!) {
                    createZone(input: $input) {
                        id
                    }
                }
            `,
            { input: { name: 'DACH', memberIds: [austria.id] } },
        );
        const { taxCategories } = await adminClient.query(gql`
            query {
                taxCategories {
                    items {
                        id
                    }
                }
            }
        `);
        await adminClient.query(
            gql`
                mutation ($input: CreateTaxRateInput!) {
                    createTaxRate(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    name: 'DACH standard',
                    value: 20,
                    enabled: true,
                    categoryId: taxCategories.items[0].id,
                    zoneId: createZone.id,
                },
            },
        );

        const report = await check();
        expect(report.findings).toContainEqual(
            expect.objectContaining({
                code: 'store.tax.ambiguous-zone-rates',
                severity: 'WARNING',
                countryCode: 'AT',
                taxCategoryId: taxCategories.items[0].id,
            }),
        );
    });

    it('reports a Market currency that has no variant prices', async () => {
        const { activeScope } = await adminClient.query(gql`
            query {
                activeScope {
                    store {
                        id
                    }
                }
            }
        `);
        const activeStore = activeScope.store;
        const eurMarket = await createMarket(adminClient, {
            storeId: activeStore.id,
            code: 'readiness-eur',
            currencyCode: CurrencyCode.EUR,
        });
        try {
            const report = await check();
            const findings = report.findings.filter(f => f.code === 'store.market.missing-prices');
            // The EUR Market lacks EUR prices. The USD Market sells in USD only, so it lacks none.
            expect(findings).toHaveLength(1);
            expect(findings[0]).toMatchObject({ severity: 'ERROR', storeId: activeStore.id });
            expect(findings[0].message).toContain('EUR');
            expect(findings[0].message).toContain(`in EUR in market "${eurMarket.code}",`);
        } finally {
            await adminClient.query(DELETE_MARKET, { id: eurMarket.id });
        }
    });

    it('reports the listed variants with no price in a market', async () => {
        expect(codes(await check())).not.toContain('store.market.missing-prices');
        const { createProduct } = await adminClient.query(gql`
            mutation {
                createProduct(
                    input: {
                        translations: [
                            { languageCode: en, name: "Unpriced", slug: "unpriced", description: "" }
                        ]
                    }
                ) {
                    id
                }
            }
        `);
        await adminClient.query(
            gql`
                mutation ($input: [CreateProductVariantInput!]!) {
                    createProductVariants(input: $input) {
                        id
                    }
                }
            `,
            {
                input: [
                    {
                        productId: createProduct.id,
                        sku: 'UNPRICED',
                        translations: [{ languageCode: LanguageCode.en, name: 'Unpriced' }],
                    },
                ],
            },
        );
        try {
            const report = await check();
            const finding = report.findings.find(f => f.code === 'store.market.missing-prices');
            const market = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Market)
                .findOneByOrFail({ storeId: 1 });
            expect(finding?.message).toMatch(/^1 product variant\(s\) .* in USD in market "/);
            expect(finding?.message).toContain(`in market "${market.code}",`);
        } finally {
            await adminClient.query(
                gql`
                    mutation ($id: ID!) {
                        deleteProduct(id: $id) {
                            result
                        }
                    }
                `,
                { id: createProduct.id },
            );
        }
    });

    it("warns of a Seller's approved Listings without a price, until the Seller prices them", async () => {
        const { createSeller } = await adminClient.query(
            gql`
                mutation ($input: CreateSellerInput!) {
                    createSeller(input: $input) {
                        id
                    }
                }
            `,
            { input: { name: 'Listing Seller' } },
        );
        const { createListing } = await adminClient.query(
            gql`
                mutation ($input: CreateListingInput!) {
                    createListing(input: $input) {
                        id
                    }
                }
            `,
            { input: { productVariantId: 'T_1', storeId: 'T_1', sellerId: createSeller.id } },
        );
        const sellerFindings = async () =>
            (await check()).findings.filter(f => f.code === 'store.seller-listings-missing-prices');
        // A pending Listing is not an offer yet
        expect(await sellerFindings()).toEqual([]);

        await adminClient.query(
            gql`
                mutation ($id: ID!, $status: ListingStatus!) {
                    setListingStatus(id: $id, status: $status) {
                        id
                    }
                }
            `,
            { id: createListing.id, status: 'APPROVED' },
        );
        const [finding, ...others] = await sellerFindings();
        expect(others).toEqual([]);
        expect(finding).toMatchObject({ severity: 'WARNING', storeId: 'T_1' });
        expect(finding.message).toContain('"Listing Seller"');
        expect(finding.message).toContain('USD');
        // The shop's own prices are complete, so the store is not held back by the Seller
        expect(codes(await check())).not.toContain('store.market.missing-prices');

        const { createPriceList } = await adminClient.query(
            gql`
                mutation ($input: CreatePriceListInput!) {
                    createPriceList(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    owner: { kind: 'SELLER', sellerId: createSeller.id },
                    name: 'Listing Seller prices',
                    code: 'listing-seller-usd',
                    currencyCode: CurrencyCode.USD,
                    pricesIncludeTax: false,
                },
            },
        );
        await upsertPriceListEntries(adminClient, createPriceList.id, [
            { productVariantId: 'T_1', type: 'FIXED_PRICE', price: 1000 },
        ]);
        try {
            expect(await sellerFindings()).toEqual([]);

            // A disabled list prices nothing
            await adminClient.query(
                gql`
                    mutation ($input: UpdatePriceListInput!) {
                        updatePriceList(input: $input) {
                            id
                        }
                    }
                `,
                { input: { id: createPriceList.id, enabled: false } },
            );
            expect((await sellerFindings()).map(f => f.severity)).toEqual(['WARNING']);
        } finally {
            await adminClient.query(
                gql`
                    mutation ($id: ID!, $status: ListingStatus!) {
                        setListingStatus(id: $id, status: $status) {
                            id
                        }
                    }
                `,
                { id: createListing.id, status: 'PAUSED' },
            );
            await adminClient.query(
                gql`
                    mutation ($id: ID!) {
                        deletePriceList(id: $id) {
                            result
                        }
                    }
                `,
                { id: createPriceList.id },
            );
        }
        expect(await sellerFindings()).toEqual([]);
    });

    it('warns about the variants whose price rises with quantity', async () => {
        const code = 'store.price-rises-with-quantity';
        expect(codes(await check())).not.toContain(code);
        const { activeScope } = await adminClient.query(gql`
            query {
                activeScope {
                    store {
                        id
                    }
                }
            }
        `);
        const activeStore = activeScope.store;

        async function createList(
            name: string,
            entries: Array<[string, number, number]>,
            type: 'FIXED_PRICE' | 'PERCENTAGE_DISCOUNT' = 'FIXED_PRICE',
        ) {
            const { createPriceList } = await adminClient.query(
                gql`
                    mutation ($input: CreatePriceListInput!) {
                        createPriceList(input: $input) {
                            id
                        }
                    }
                `,
                {
                    input: {
                        owner: { kind: 'STORE', storeId: activeStore.id },
                        name,
                        code: name,
                        currencyCode: CurrencyCode.USD,
                        priority: 1,
                    },
                },
            );
            await upsertPriceListEntries(
                adminClient,
                createPriceList.id,
                entries.map(([productVariantId, minQuantity, price]) => ({
                    productVariantId,
                    type,
                    minQuantity,
                    [type === 'FIXED_PRICE' ? 'price' : 'percentage']: price,
                })),
            );
        }

        // T_2 gets cheaper at 10, which is not reported
        await createList('cheaper-in-bulk', [
            ['T_2', 1, 200],
            ['T_2', 10, 100],
        ]);
        expect(codes(await check())).not.toContain(code);

        // T_1 gets dearer at 10 within one list, and T_3 because another list takes over there
        await createList('dearer-in-bulk', [
            ['T_1', 1, 100],
            ['T_1', 10, 200],
            ['T_3', 10, 99_999_900],
        ]);

        // T_4 takes less off at 10
        await createList(
            'less-off-in-bulk',
            [
                ['T_4', 1, 20],
                ['T_4', 10, 10],
            ],
            'PERCENTAGE_DISCOUNT',
        );

        const report = await check();
        const finding = report.findings.find(f => f.code === code);
        expect(finding?.severity).toBe('WARNING');
        expect(finding?.message).toMatch(/^3 product variant\(s\)/);
    });

    it("warns of a Seller's coupon code which a promotion of the Store has too", async () => {
        const createPromotion = (couponCode: string, owner?: { kind: string; sellerId: string }) =>
            adminClient.query(
                gql`
                    mutation ($input: CreatePromotionInput!) {
                        createPromotion(input: $input) {
                            ... on Promotion {
                                id
                            }
                            ... on ErrorResult {
                                errorCode
                            }
                        }
                    }
                `,
                {
                    input: {
                        enabled: true,
                        couponCode,
                        owner,
                        conditions: [],
                        actions: [
                            {
                                code: 'order_fixed_discount',
                                arguments: [{ name: 'discount', value: '100' }],
                            },
                        ],
                        translations: [{ languageCode: LanguageCode.en, name: `promotion ${couponCode}` }],
                    },
                },
            );
        const { createSeller } = await adminClient.query(
            gql`
                mutation ($input: CreateSellerInput!) {
                    createSeller(input: $input) {
                        id
                        name
                    }
                }
            `,
            { input: { name: 'Coupon Seller' } },
        );
        await createPromotion('SHARED10');
        // The Seller does not sell in the Store yet, so its promotion may take the code
        const sellerPromotion = await createPromotion('shared10', {
            kind: 'SELLER',
            sellerId: createSeller.id,
        });
        expect(sellerPromotion.createPromotion.id).toBeDefined();
        const clashes = async () =>
            (await check()).findings.filter(f => f.code === 'store.seller-coupon-code-clash');
        expect(await clashes()).toEqual([]);

        const { createListing } = await adminClient.query(
            gql`
                mutation ($input: CreateListingInput!) {
                    createListing(input: $input) {
                        id
                    }
                }
            `,
            { input: { productVariantId: 'T_1', storeId: 'T_1', sellerId: createSeller.id } },
        );
        const setStatus = (status: string) =>
            adminClient.query(
                gql`
                    mutation ($id: ID!, $status: ListingStatus!) {
                        setListingStatus(id: $id, status: $status) {
                            id
                        }
                    }
                `,
                { id: createListing.id, status },
            );
        await setStatus('APPROVED');
        try {
            const [finding, ...others] = await clashes();
            expect(others).toEqual([]);
            expect(finding).toMatchObject({
                severity: 'WARNING',
                storeId: 'T_1',
            });
            expect(finding.message).toContain('"shared10"');
            expect(finding.message).toContain('"Coupon Seller"');

            // A soft-deleted Seller's promotions are left out
            const sellers = server.app.get(TransactionalConnection).rawConnection.getRepository(Seller);
            const sellerId = Number(createSeller.id.replace('T_', ''));
            await sellers.update(sellerId, { deletedAt: new Date() });
            try {
                expect(await clashes()).toEqual([]);
            } finally {
                await sellers.update(sellerId, { deletedAt: null });
            }
            expect(await clashes()).toHaveLength(1);
        } finally {
            await setStatus('PAUSED');
        }
        expect(await clashes()).toEqual([]);
    });

    it('reports each zone for which no shipping method is eligible', async () => {
        const { shippingMethods } = await adminClient.query(gql`
            query {
                shippingMethods {
                    items {
                        id
                    }
                }
            }
        `);
        const setOrderMinimum = (orderMinimum: number) =>
            Promise.all(
                shippingMethods.items.map((method: { id: string }) =>
                    adminClient.query(
                        gql`
                            mutation ($input: UpdateShippingMethodInput!) {
                                updateShippingMethod(input: $input) {
                                    id
                                }
                            }
                        `,
                        {
                            input: {
                                id: method.id,
                                translations: [],
                                checker: {
                                    code: 'default-shipping-eligibility-checker',
                                    arguments: [{ name: 'orderMinimum', value: String(orderMinimum) }],
                                },
                            },
                        },
                    ),
                ),
            );
        const { zones } = await adminClient.query(gql`
            query {
                zones {
                    items {
                        id
                        members {
                            enabled
                            type
                        }
                    }
                }
            }
        `);
        // A zone counts when it has an enabled country, as in the check.
        const shippingZoneIds = zones.items
            .filter((z: { members: Array<{ enabled: boolean; type: string }> }) =>
                z.members.some(m => m.enabled && m.type === 'country'),
            )
            .map((z: { id: string }) => z.id)
            .sort();
        await setOrderMinimum(1_000_000_000);
        try {
            const report = await check();
            const ineligible = report.findings.filter(f => f.code === 'store.shipping.no-eligible-method');
            // One finding per zone the channel ships to.
            expect(ineligible.map(f => f.entityId).sort()).toEqual(shippingZoneIds);
            expect(ineligible[0]).toMatchObject({ severity: 'ERROR', entityType: 'Zone' });
            expect(ineligible[0].countryCode).toMatch(/^[A-Z]{2}$/);
        } finally {
            await setOrderMinimum(0);
        }
        const restored = await check();
        expect(codes(restored)).not.toContain('store.shipping.no-eligible-method');
    });

    it('checks only the Stores asked for, and refuses an unknown one', async () => {
        const { zones } = await adminClient.query(gql`
            query {
                zones(options: { take: 1 }) {
                    items {
                        id
                    }
                }
            }
        `);
        const { storeId } = await createStore(adminClient, {
            code: 'second',
            token: SECOND_STORE_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultTaxZoneId: zones.items[0].id,
            defaultShippingZoneId: zones.items[0].id,
        });
        const report = await check([storeId]);
        const storeIds = new Set(report.findings.filter(f => f.storeId != null).map(f => f.storeId));
        // The new channel has no payment method, so it has findings, and only it is checked.
        expect([...storeIds]).toEqual([storeId]);
        expect(codes(report)).toContain('store.no-payment-method');

        await expect(check(['T_99999'])).rejects.toThrow(/No Store with the id "99999"/);
    });

    it('shows a Store administrator only their Store, and not the superadmin password', async () => {
        const { stores } = await adminClient.query(gql`
            query {
                stores {
                    items {
                        id
                        code
                    }
                }
            }
        `);
        const second = stores.items.find((c: { code: string }) => c.code === 'second');
        const defaultStore = stores.items.find((c: { code: string }) => c.code === DEFAULT_STORE_CODE);
        const { createRole } = await adminClient.query(
            gql`
                mutation ($input: CreateRoleInput!) {
                    createRole(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    code: 'second-settings',
                    description: 'Second settings',
                    permissions: ['ReadSettings'],
                },
            },
        );
        await adminClient.query(
            gql`
                mutation ($input: CreateAdministratorInput!) {
                    createAdministrator(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    firstName: 'Second',
                    lastName: 'Admin',
                    emailAddress: 'second@example.test',
                    password: 'test',
                    roleAssignments: [{ roleId: createRole.id, scope: storeScope(second.id) }],
                },
            },
        );
        await adminClient.asUserWithCredentials('second@example.test', 'test');
        adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
        try {
            const report = await check();
            const storeIds = new Set(report.findings.filter(f => f.storeId != null).map(f => f.storeId));
            expect([...storeIds]).toEqual([second.id]);
            expect(codes(report)).not.toContain('store.auth.default-superadmin-password');
            const payment = report.findings.find(f => f.code === 'store.no-payment-method');
            expect(payment?.fixes[0].id).toBe('payment-method.list-handlers');

            await expect(check([defaultStore.id])).rejects.toThrow(/not currently authorized/);
        } finally {
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.asSuperAdmin();
        }
    });

    it('reports the gaps of each further Market of a Store', async () => {
        const { zones } = await adminClient.query(gql`
            query {
                zones(options: { take: 1 }) {
                    items {
                        id
                    }
                }
            }
        `);
        const { storeId } = await createStore(adminClient, {
            code: 'markets',
            token: 'markets-token',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultTaxZoneId: zones.items[0].id,
            defaultShippingZoneId: zones.items[0].id,
        });
        const { stockLocations } = await adminClient.query(gql`
            query {
                stockLocations(options: { take: 1 }) {
                    items {
                        id
                    }
                }
            }
        `);
        const { createStockLocation } = await adminClient.query(gql`
            mutation {
                createStockLocation(input: { name: "Shared warehouse" }) {
                    id
                }
            }
        `);
        const ASSIGN_STOCK_LOCATIONS = gql`
            mutation ($input: StockLocationsToStoresInput!) {
                assignStockLocationsToStores(input: $input) {
                    id
                }
            }
        `;
        // The Store keeps the first location, so it still has stock after the removal below.
        await adminClient.query(ASSIGN_STOCK_LOCATIONS, {
            input: { stockLocationIds: [stockLocations.items[0].id], storeIds: [storeId] },
        });
        await adminClient.query(ASSIGN_STOCK_LOCATIONS, {
            input: { stockLocationIds: [createStockLocation.id], storeIds: [storeId] },
        });
        // A Market is created in a global context, for a Store other than the default one
        adminClient.setSalesChannelToken(null);
        await adminClient.query(
            gql`
                mutation ($input: CreateMarketInput!) {
                    createMarket(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    storeId,
                    code: 'incomplete',
                    currencyCode: CurrencyCode.EUR,
                    defaultLanguageCode: LanguageCode.en,
                    pricesIncludeTax: true,
                    stockLocationIds: [createStockLocation.id],
                },
            },
        );
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const marketFindings = async () =>
            (await check([storeId])).findings.filter(f => f.code.startsWith('store.market.'));

        expect((await marketFindings()).map(f => [f.code, f.severity])).toEqual([
            ['store.market.no-default-tax-zone', 'ERROR'],
            ['store.market.no-default-shipping-zone', 'ERROR'],
            ['store.market.no-tax-country', 'WARNING'],
        ]);

        // Without the assignment, the Market's only location is no longer one of the Store's.
        // removeStockLocationsFromStores() refuses this while the Market's list names the location,
        // so the row is removed as a direct write would.
        const decode = (id: string) => Number(id.replace('T_', ''));
        await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(StockLocationStore)
            .delete({ stockLocationId: decode(createStockLocation.id), storeId: decode(storeId) });
        const stock = (await marketFindings()).find(f => f.code === 'store.market.no-stock-location');
        expect(stock).toMatchObject({ severity: 'ERROR', storeId });
        expect(stock?.message).toContain('Market "incomplete"');
    });

    it('reports a failed Market read once, without reporting that the Store has no Market', async () => {
        const connection = server.app.get(TransactionalConnection);
        const getRepository = connection.getRepository.bind(connection) as (...args: any[]) => any;
        const spy = vi.spyOn(connection, 'getRepository').mockImplementation(((...args: any[]) => {
            const repository = getRepository(...args);
            if (args.includes(Market)) {
                return Object.assign(Object.create(repository), {
                    find: () => Promise.reject(new Error('The Markets could not be read')),
                });
            }
            return repository;
        }) as any);
        try {
            const report = await check(['T_1']);
            expect(
                report.findings.filter(f => f.code === 'store.check.failed').map(f => f.message),
            ).toContainEqual(expect.stringContaining('"markets"'));
            expect(codes(report)).not.toContain('store.no-market');
        } finally {
            spy.mockRestore();
        }
    });

    it('refuses an administrator without ReadSettings', async () => {
        const { createRole } = await adminClient.query(
            gql`
                mutation ($input: CreateRoleInput!) {
                    createRole(input: $input) {
                        id
                    }
                }
            `,
            { input: { code: 'catalog-only', description: 'Catalog only', permissions: ['ReadCatalog'] } },
        );
        const { activeScope } = await adminClient.query(gql`
            query {
                activeScope {
                    store {
                        id
                    }
                }
            }
        `);
        const activeStore = activeScope.store;
        await adminClient.query(
            gql`
                mutation ($input: CreateAdministratorInput!) {
                    createAdministrator(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    firstName: 'Catalog',
                    lastName: 'Admin',
                    emailAddress: 'catalog@example.test',
                    password: 'test',
                    roleAssignments: [{ roleId: createRole.id, scope: storeScope(activeStore.id) }],
                },
            },
        );
        await adminClient.asUserWithCredentials('catalog@example.test', 'test');
        try {
            await expect(check()).rejects.toThrow(/not currently authorized/);
        } finally {
            await adminClient.asSuperAdmin();
        }
    });

    it('allows a multi-Store admin with ReadSettings to call storeReadiness headerless for covered Stores only, without leaking unscoped findings or allowing wrong-Store/Seller scopes', async () => {
        // Set up 3 fresh Stores (none have a payment method, so each produces Store-scoped findings)
        // plus an empty global Zone (produces an unscoped finding with storeId: null for global callers).
        const { zones } = await adminClient.query(gql`
            query {
                zones(options: { take: 1 }) {
                    items {
                        id
                    }
                }
            }
        `);
        const zoneId = zones.items[0].id;
        adminClient.setSalesChannelToken(null);
        adminClient.setChannelToken(null);
        const { createZone: emptyGlobalZone } = await adminClient.query(gql`
            mutation {
                createZone(input: { name: "Empty Global Readiness Zone" }) {
                    id
                }
            }
        `);
        const { storeId: coveredA } = await createStore(adminClient, {
            code: 'readiness-covered-a',
            token: 'readiness-covered-a-token',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultTaxZoneId: zoneId,
            defaultShippingZoneId: zoneId,
        });
        const { storeId: coveredB } = await createStore(adminClient, {
            code: 'readiness-covered-b',
            token: 'readiness-covered-b-token',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultTaxZoneId: zoneId,
            defaultShippingZoneId: zoneId,
        });
        const { storeId: uncovered } = await createStore(adminClient, {
            code: 'readiness-uncovered',
            token: 'readiness-uncovered-token',
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultTaxZoneId: zoneId,
            defaultShippingZoneId: zoneId,
        });

        // Confirm SuperAdmin sees the unscoped global finding (storeId: null) for the empty global Zone
        const superadminReport = await check();
        expect(
            superadminReport.findings.some(f => f.storeId === null && f.entityId === emptyGlobalZone.id),
        ).toBe(true);

        const { createRole: readSettingsRole } = await adminClient.query(
            gql`
                mutation ($input: CreateRoleInput!) {
                    createRole(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    code: 'multi-store-read-settings',
                    description: 'Read settings on two stores',
                    permissions: ['ReadSettings'],
                },
            },
        );
        const { createRole: readCatalogRole } = await adminClient.query(
            gql`
                mutation ($input: CreateRoleInput!) {
                    createRole(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    code: 'uncovered-store-catalog-only',
                    description: 'Catalog only on uncovered store',
                    permissions: ['ReadCatalog'],
                },
            },
        );
        // Admin holds ReadSettings on coveredA & coveredB, and only ReadCatalog (no ReadSettings) on uncovered.
        await adminClient.query(
            gql`
                mutation ($input: CreateAdministratorInput!) {
                    createAdministrator(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    firstName: 'MultiStore',
                    lastName: 'Ops',
                    emailAddress: 'multi-store-readiness@example.test',
                    password: 'test',
                    roleAssignments: [
                        { roleId: readSettingsRole.id, scope: storeScope(coveredA) },
                        { roleId: readSettingsRole.id, scope: storeScope(coveredB) },
                        { roleId: readCatalogRole.id, scope: storeScope(uncovered) },
                    ],
                },
            },
        );
        const { createSeller } = await adminClient.query(gql`
            mutation {
                createSeller(input: { name: "Readiness Seller" }) {
                    id
                }
            }
        `);

        await adminClient.asUserWithCredentials('multi-store-readiness@example.test', 'test');
        adminClient.setStoreHeader(undefined);
        adminClient.setSellerHeader(undefined);
        adminClient.setSalesChannelToken(null);
        adminClient.setChannelToken(null);
        try {
            // 1. Headerless call checks exactly the 2 Stores with ReadSettings and leaks no unscoped findings
            const report = await check();
            const reportedStoreIds = [
                ...new Set(report.findings.map(f => f.storeId).filter((id): id is string => id != null)),
            ].sort();
            expect(reportedStoreIds).toEqual([coveredA, coveredB].sort());
            expect(report.findings.some(f => f.storeId === null)).toBe(false);

            // 2. Explicit storeIds for a covered Store succeeds; uncovered Store (ReadCatalog only) is forbidden
            const singleReport = await check([coveredA]);
            expect(singleReport.findings.some(f => f.storeId === coveredA)).toBe(true);
            expect(singleReport.findings.some(f => f.storeId === coveredB)).toBe(false);
            await expect(check([uncovered])).rejects.toThrow(/not currently authorized/);

            // 3. Targeting a Store via vendure-store where the admin lacks ReadSettings is forbidden
            // even though they hold ReadSettings on other Stores
            adminClient.setStoreHeader(uncovered);
            await expect(check()).rejects.toThrow(/not currently authorized/);
            adminClient.setStoreHeader(undefined);

            // 4. Seller context is forbidden even for a SuperAdmin
            await adminClient.asSuperAdmin();
            adminClient.setSellerHeader(createSeller.id);
            await expect(check()).rejects.toThrow(/not currently authorized/);
            adminClient.setSellerHeader(undefined);

            // 5. Unauthenticated request is forbidden
            await adminClient.asAnonymousUser();
            await expect(check()).rejects.toThrow(/not currently authorized/);
        } finally {
            adminClient.setStoreHeader(undefined);
            adminClient.setSellerHeader(undefined);
            await adminClient.asSuperAdmin();
            await adminClient.query(
                gql`
                    mutation ($id: ID!) {
                        deleteZone(id: $id) {
                            result
                        }
                    }
                `,
                { id: emptyGlobalZone.id },
            );
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        }
    });

    it('lists the variants a missing-prices finding counts, and drops each one that gets a price', async () => {
        // The default Store's context, so its price lists belong to the Store and not to the platform
        adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const { activeScope } = await adminClient.query(gql`
            query {
                activeScope {
                    store {
                        id
                    }
                }
            }
        `);
        const storeId: string = activeScope.store.id;
        const chf = await createMarket(adminClient, {
            storeId,
            code: 'readiness-chf',
            currencyCode: CurrencyCode.CHF,
        });
        const priceListIds: string[] = [];
        const missingPrices = async (options?: {
            skip?: number;
            take?: number;
            sort?: Record<string, SortOrder>;
            filter?: Record<string, Record<string, unknown>>;
        }) =>
            (await adminClient.query(MISSING_PRICES, { marketId: chf.id, options }))
                .storeReadinessMissingPrices as { items: Array<{ id: string }>; totalItems: number };
        const chfFinding = async () =>
            (await check([storeId])).findings.find(
                f => f.code === 'store.market.missing-prices' && f.missingPrices?.marketId === chf.id,
            );
        try {
            // The finding names its Market as data, and the list has what it counts
            const finding = await chfFinding();
            expect(finding?.missingPrices).toEqual({
                storeId,
                marketId: chf.id,
                marketCode: 'readiness-chf',
                currencyCode: CurrencyCode.CHF,
                totalItems: 4,
            });
            // Only the CHF Market lacks prices: the USD Market has its own
            expect(
                (await check([storeId])).findings.filter(f => f.code === 'store.market.missing-prices'),
            ).toHaveLength(1);
            const first = await missingPrices({ take: 3 });
            const rest = await missingPrices({ skip: 3, take: 3 });
            // The page names its Market, so a page needs nothing else to show it
            expect(first).toMatchObject({
                totalItems: 4,
                storeId,
                marketId: chf.id,
                marketCode: 'readiness-chf',
                currencyCode: CurrencyCode.CHF,
            });
            expect(rest.totalItems).toBe(4);
            expect([...first.items, ...rest.items].map(v => v.id)).toEqual(['T_1', 'T_2', 'T_3', 'T_4']);
            await expect(missingPrices({ take: 101 })).rejects.toThrow(/Cannot take more than 100/);
            // The options sort and filter the variants as other variant lists do
            const sorted = await missingPrices({
                sort: { id: SortOrder.DESC },
                filter: { id: { in: ['T_1', 'T_2', 'T_3'] } },
            });
            expect(sorted.items.map(v => v.id)).toEqual(['T_3', 'T_2', 'T_1']);
            expect(sorted.totalItems).toBe(3);
            // The filter fields which are not columns of the variant work as in other variant lists
            const unowned = await missingPrices({
                filter: { ownerStoreId: { isNull: true }, ownerSellerId: { isNull: true } },
            });
            expect(unowned.totalItems).toBe(4);
            // The variants of the fixture have no facet values of their own
            const withFacetValue = await missingPrices({ filter: { facetValueId: { eq: 'T_1' } } });
            expect(withFacetValue.totalItems).toBe(0);
            // All four variants belong to one Product: the ID orders the rows a sort leaves tied
            const byProduct = await missingPrices({ sort: { productId: SortOrder.ASC }, take: 2 });
            const byProductRest = await missingPrices({
                sort: { productId: SortOrder.ASC },
                skip: 2,
                take: 2,
            });
            expect([...byProduct.items, ...byProductRest.items].map(v => v.id)).toEqual([
                'T_1',
                'T_2',
                'T_3',
                'T_4',
            ]);

            const { createPriceList } = await adminClient.query(CREATE_PRICE_LIST, {
                input: {
                    name: 'Swiss prices',
                    code: 'readiness-chf-prices',
                    currencyCode: CurrencyCode.CHF,
                    marketIds: [chf.id],
                    pricesIncludeTax: false,
                },
            });
            priceListIds.push(createPriceList.id);
            await upsertPriceListEntries(adminClient, createPriceList.id, [
                // Zero is a price
                { productVariantId: 'T_1', type: 'FIXED_PRICE', price: 0 },
                // A tier only prices from 10 items: one item still has no price
                { productVariantId: 'T_2', type: 'FIXED_PRICE', price: 900, minQuantity: 10 },
                // A percentage only changes a price which an entry gives
                { productVariantId: 'T_3', type: 'PERCENTAGE_DISCOUNT', percentage: 10 },
            ]);
            expect((await missingPrices()).items.map(v => v.id)).toEqual(['T_2', 'T_3', 'T_4']);

            // A Market which excludes a variant does not sell it, so its missing price is no gap
            await adminClient.query(
                gql`
                    mutation ($input: MarketExclusionsInput!) {
                        addMarketExclusions(input: $input) {
                            id
                        }
                    }
                `,
                { input: { marketId: chf.id, productVariantIds: ['T_4'] } },
            );
            // OSS-2002 — the finding leaves the excluded variant out of its count, as the list does
            expect((await missingPrices()).items.map(v => v.id)).toEqual(['T_2', 'T_3']);
            expect((await chfFinding())?.missingPrices?.totalItems).toBe(2);

            // A price that a global list gives, which the Store inherits, is a price
            adminClient.setSalesChannelToken(null);
            const { createPriceList: globalList } = await adminClient.query(CREATE_PRICE_LIST, {
                input: {
                    owner: { kind: 'GLOBAL' },
                    name: 'Global CHF prices',
                    code: 'readiness-global-chf',
                    currencyCode: CurrencyCode.CHF,
                    pricesIncludeTax: false,
                },
            });
            priceListIds.push(globalList.id);
            await upsertPriceListEntries(adminClient, globalList.id, [
                { productVariantId: 'T_3', type: 'FIXED_PRICE', price: 1200 },
            ]);
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

            const after = await missingPrices();
            expect(after).toMatchObject({ items: [{ id: 'T_2' }], totalItems: 1 });
            expect(after.items).toHaveLength(1);
            expect((await chfFinding())?.missingPrices?.totalItems).toBe(1);

            // A Store administrator reads the Market only through the Store
            const { createRole } = await adminClient.query(CREATE_ROLE, {
                input: {
                    code: 'missing-prices-reader',
                    description: 'Missing prices reader',
                    permissions: ['ReadSettings', 'ReadCatalog'],
                },
            });
            const { createRole: settingsOnly } = await adminClient.query(CREATE_ROLE, {
                input: {
                    code: 'missing-prices-settings-only',
                    description: 'Settings only',
                    permissions: ['ReadSettings'],
                },
            });
            for (const [email, roleId] of [
                ['missing-prices@example.test', createRole.id],
                ['missing-prices-settings@example.test', settingsOnly.id],
            ]) {
                await adminClient.query(CREATE_ADMINISTRATOR, {
                    input: {
                        firstName: 'Missing',
                        lastName: 'Prices',
                        emailAddress: email,
                        password: 'test',
                        roleAssignments: [{ roleId, scope: storeScope(storeId) }],
                    },
                });
            }
            try {
                await adminClient.asUserWithCredentials('missing-prices@example.test', 'test');
                expect(await missingPrices()).toEqual(after);
                // Another Store's context cannot read this Store's list
                adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
                await expect(missingPrices()).rejects.toThrow(/not currently authorized/);
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

                // The finding is for ReadSettings, but the variants need catalog access too
                await adminClient.asUserWithCredentials('missing-prices-settings@example.test', 'test');
                expect((await chfFinding())?.missingPrices?.totalItems).toBe(1);
                await expect(missingPrices()).rejects.toThrow(/not currently authorized/);
            } finally {
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await adminClient.asSuperAdmin();
            }
        } finally {
            adminClient.setSalesChannelToken(null);
            for (const id of priceListIds) {
                await adminClient.query(DELETE_PRICE_LIST, { id });
            }
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(DELETE_MARKET, { id: chf.id });
        }
        expect(codes(await check([storeId]))).not.toContain('store.market.missing-prices');
    });

    it("reads another Store's Market in a global context, and not in the context of a Store", async () => {
        const { stores } = await adminClient.query(gql`
            query {
                stores {
                    items {
                        id
                        code
                    }
                }
            }
        `);
        const second = stores.items.find((c: { code: string }) => c.code === 'second');
        adminClient.setSalesChannelToken(null);
        try {
            const { markets } = await adminClient.query(
                gql`
                    query ($storeId: ID) {
                        markets(storeId: $storeId) {
                            items {
                                id
                            }
                        }
                    }
                `,
                { storeId: second.id },
            );
            const marketId = markets.items[0].id;
            const { storeReadinessMissingPrices } = await adminClient.query(MISSING_PRICES, { marketId });
            expect(storeReadinessMissingPrices).toMatchObject({ storeId: second.id, marketId });

            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await expect(adminClient.query(MISSING_PRICES, { marketId })).rejects.toThrow(
                /not currently authorized/,
            );
        } finally {
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        }
    });

    it('refuses an unknown Market', async () => {
        await expect(adminClient.query(MISSING_PRICES, { marketId: 'T_999' })).rejects.toThrow(
            /No Market with the id/,
        );
    });
});
