import { type Browser, expect, type Page } from '@playwright/test';

import { LS_KEY_ACTIVE_SCOPE, LS_KEY_USER_SETTINGS } from '../../src/lib/storage-keys.js';
import { DEFAULT_SELLER_ID, DEFAULT_STORE_ID } from '../constants.js';
import { LoginPage } from '../page-objects/login-page.js';

import { attemptAll } from './clean-up.js';
import { VendureAdminClient } from './vendure-admin-client.js';

/** The password of the administrators that {@link ScopeFixtures.createAdministrator} creates. */
export const E2E_ADMIN_PASSWORD = 'test-password';

/**
 * Creates and deletes the Stores, Sellers, Roles and Administrators that the role assignment
 * tests grant Roles at, through the Admin API.
 */
export class ScopeFixtures {
    readonly storeIds: string[] = [];
    readonly sellerIds: string[] = [];
    readonly roleIds: string[] = [];
    readonly administratorIds: string[] = [];
    readonly customerPoolIds: string[] = [];
    /** Products to delete, with the SalesChannel token they were created in. */
    readonly products: Array<{ id: string; salesChannelToken?: string }> = [];

    private constructor(
        private readonly client: VendureAdminClient,
        private readonly close: () => Promise<void>,
    ) {}

    static async open(browser: Browser) {
        const context = await browser.newContext();
        const client = new VendureAdminClient(await context.newPage());
        await client.login();
        return new ScopeFixtures(client, () => context.close());
    }

    gql(...args: Parameters<VendureAdminClient['gql']>) {
        return this.client.gql(...args);
    }

    /**
     * Creates or replaces entries of a price list, without stating the entries they replace.
     * Throws with the failure messages if the server saved none of them.
     */
    async upsertPriceListEntries(
        priceListId: string,
        entries: Array<Record<string, unknown>>,
        salesChannelToken?: string,
    ): Promise<void> {
        await this.saveEntryChanges(
            { upserts: entries.map(entry => ({ priceListId, entry })) },
            salesChannelToken,
        );
    }

    /** Removes entries of a price list by their variant and minimum quantity. */
    async removePriceListEntries(
        priceListId: string,
        entries: Array<{ productVariantId: string; minQuantity: number }>,
        salesChannelToken?: string,
    ): Promise<void> {
        await this.saveEntryChanges(
            { removals: entries.map(entry => ({ priceListId, ...entry })) },
            salesChannelToken,
        );
    }

    private async saveEntryChanges(input: Record<string, unknown>, salesChannelToken?: string) {
        const { savePriceListEntryChanges } = await this.gql(
            `mutation ($input: PriceListEntryChangesInput!) {
                savePriceListEntryChanges(input: $input) { saved failures { message } }
            }`,
            { input },
            salesChannelToken,
        );
        if (!savePriceListEntryChanges.saved) {
            throw new Error(
                savePriceListEntryChanges.failures
                    .map((failure: { message: string }) => failure.message)
                    .join('; '),
            );
        }
    }

    /** The id of the default Store. */
    async defaultStoreId(): Promise<string> {
        const { stores } = await this.gql(
            `query { stores(options: { sort: { id: ASC }, take: 1 }) { items { id } } }`,
        );
        return stores.items[0].id;
    }

    /**
     * Whether the variant page has too many Stores to show them all at once: `all` for a card with
     * every Store, `selling` for one with only the Stores that have the variant. Other tests can
     * leave Stores behind, so a test asks for it and does not assume it.
     */
    async hasManyStores(variantId: string): Promise<{ all: boolean; selling: boolean }> {
        const { productVariantStoreListings: listings } = await this.gql(
            `query ($id: ID!) {
                productVariantStoreListings(productVariantId: $id, options: { take: 100 }) {
                    totalItems
                    items { status }
                }
            }`,
            { id: variantId },
        );
        const selling = listings.items.filter(({ status }: { status: string }) => status !== 'NOT_LISTED');
        return { all: listings.totalItems > 6, selling: selling.length > 6 };
    }

    /**
     * Creates a Store whose code and default SalesChannel token are both `code`, with the given Store settings.
     * The default StockLocation serves it.
     */
    async createStore(
        code: string,
        settings: { currencyCode?: string; globalCatalog?: 'ALL_EXCEPT' | 'ONLY'; poolId?: string } = {},
    ): Promise<string> {
        const { zones } = await this.gql(
            `query { zones(options: { filter: { name: { eq: "Europe" } } }) { items { id } } }`,
        );
        const zoneId = zones.items[0].id as string;
        const { createStore } = await this.gql(
            `mutation ($input: CreateStoreInput!) {
                createStore(input: $input) { id }
            }`,
            {
                input: {
                    code,
                    token: code,
                    defaultLanguageCode: 'en',
                    pricesIncludeTax: false,
                    currencyCode: 'USD',
                    availableLanguageCodes: ['en'],
                    defaultTaxZoneId: zoneId,
                    defaultShippingZoneId: zoneId,
                    ...settings,
                },
            },
        );
        this.storeIds.push(createStore.id);
        // A new Store has no StockLocation: its stock is kept in the default one
        const stockLocationId = await this.firstStockLocationId();
        await this.gql(
            `mutation ($input: StockLocationsToStoresInput!) {
                assignStockLocationsToStores(input: $input) { id }
            }`,
            { input: { stockLocationIds: [stockLocationId], storeIds: [createStore.id] } },
        );
        return createStore.id;
    }

    /** Creates a Market in the Store whose SalesChannel token is `storeCode`. */
    async createMarket(storeCode: string, code: string, currencyCode: string): Promise<string> {
        const { zones } = await this.gql(
            `query { zones(options: { filter: { name: { eq: "Europe" } } }) { items { id } } }`,
        );
        const zoneId = zones.items[0].id as string;
        const { createMarket } = await this.gql(
            `mutation ($input: CreateMarketInput!) { createMarket(input: $input) { id } }`,
            {
                input: {
                    code,
                    currencyCode,
                    defaultLanguageCode: 'en',
                    pricesIncludeTax: false,
                    defaultTaxZoneId: zoneId,
                    defaultShippingZoneId: zoneId,
                },
            },
            storeCode,
        );
        return createMarket.id;
    }

    async createCustomerPool(code: string): Promise<string> {
        const { createCustomerPool } = await this.gql(
            `mutation ($input: CreateCustomerPoolInput!) { createCustomerPool(input: $input) { id } }`,
            { input: { code } },
        );
        this.customerPoolIds.push(createCustomerPool.id);
        return createCustomerPool.id;
    }

    async createSeller(name: string): Promise<string> {
        const { createSeller } = await this.gql(
            `mutation ($input: CreateSellerInput!) { createSeller(input: $input) { id } }`,
            { input: { name } },
        );
        this.sellerIds.push(createSeller.id);
        return createSeller.id;
    }

    /**
     * Creates a Role. It is owned by the context it is created in: the default Store is shared
     * (a global owner), `storeToken` makes it owned by that Store, and `sellerId` by that Seller.
     */
    async createRole(
        input: { code: string; description: string; permissions: string[] },
        owner: { storeToken?: string; sellerId?: string } = {},
    ): Promise<string> {
        const { createRole } = await this.gql(
            `mutation ($input: CreateRoleInput!) { createRole(input: $input) { id } }`,
            { input },
            owner.storeToken,
            owner.sellerId ? { 'vendure-seller': owner.sellerId } : undefined,
        );
        this.roleIds.push(createRole.id);
        return createRole.id;
    }

    async createAdministrator(
        name: string,
        roleAssignments: Array<{ roleId: string; scope: Record<string, string> }>,
    ): Promise<string> {
        const { createAdministrator } = await this.gql(
            `mutation ($input: CreateAdministratorInput!) { createAdministrator(input: $input) { id } }`,
            {
                input: {
                    firstName: 'E2E',
                    lastName: name,
                    emailAddress: `${name}@test.com`,
                    password: E2E_ADMIN_PASSWORD,
                    roleAssignments,
                },
            },
        );
        this.administratorIds.push(createAdministrator.id);
        return createAdministrator.id;
    }

    /**
     * Creates a Product with one variant. Created with a Store's SalesChannel token (its code), the
     * Store owns it; without one it is global.
     */
    async createProduct(
        name: string,
        options: { salesChannelToken?: string; stockOnHand?: number; trackInventory?: boolean } = {},
    ): Promise<{ productId: string; variantId: string }> {
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const { createProduct } = await this.gql(
            `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
            { input: { translations: [{ languageCode: 'en', name, slug, description: '' }] } },
            options.salesChannelToken,
        );
        this.products.push({ id: createProduct.id, salesChannelToken: options.salesChannelToken });
        const stockOnHand = options.stockOnHand ?? 100;
        // A global context has no Store, so no currency and no default stock location: name them
        const stockAndPrice = options.salesChannelToken
            ? { price: 1000, stockOnHand }
            : {
                  prices: [{ currencyCode: 'USD', price: 1000 }],
                  stockLevels: [{ stockLocationId: await this.firstStockLocationId(), stockOnHand }],
              };
        const { createProductVariants } = await this.gql(
            `mutation ($input: [CreateProductVariantInput!]!) { createProductVariants(input: $input) { id } }`,
            {
                input: [
                    {
                        productId: createProduct.id,
                        sku: `${slug}-sku`,
                        ...stockAndPrice,
                        trackInventory: options.trackInventory ? 'TRUE' : 'INHERIT',
                        translations: [{ languageCode: 'en', name }],
                    },
                ],
            },
            options.salesChannelToken,
        );
        return { productId: createProduct.id, variantId: createProductVariants[0].id };
    }

    private async firstStockLocationId(): Promise<string> {
        const { stockLocations } = await this.gql(
            `query { stockLocations(options: { sort: { id: ASC }, take: 1 }) { items { id } } }`,
        );
        return stockLocations.items[0].id;
    }

    /**
     * Creates an administrator with one Role of the given permissions at the given scope, and
     * returns the email address to sign in with.
     */
    async createAdministratorWithRole(
        name: string,
        permissions: string[],
        scope: Record<string, string>,
    ): Promise<string> {
        const roleId = await this.createRole({ code: `${name}-role`, description: name, permissions });
        await this.createAdministrator(name, [{ roleId, scope }]);
        return `${name}@test.com`;
    }

    /**
     * Signs in as an administrator created here, in a new browser context, so that the scope it
     * picks is not saved in the user settings of the shared superadmin.
     */
    async signIn(
        browser: Browser,
        emailAddress: string,
    ): Promise<{ page: Page; close: () => Promise<void> }> {
        const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
        const page = await context.newPage();
        const loginPage = new LoginPage(page);
        await loginPage.goto();
        await loginPage.login(emailAddress, E2E_ADMIN_PASSWORD);
        await expect(page).not.toHaveURL(/\/login/, { timeout: 15_000 });
        return { page, close: () => context.close() };
    }

    /**
     * Deletes everything created, then closes the API client's browser context. A deletion that
     * fails does not stop the others: the errors are thrown at the end.
     */
    async cleanUp() {
        const deleteEach = (mutation: string, ids: string[]) =>
            ids.map(id => () => this.gql(`mutation ($id: ID!) { ${mutation}(id: $id) { result } }`, { id }));
        const deleteAll = (mutation: string, ids: string[]) =>
            ids.length
                ? [() => this.gql(`mutation ($ids: [ID!]!) { ${mutation}(ids: $ids) { result } }`, { ids })]
                : [];
        await attemptAll([
            ...this.products.map(
                product => () =>
                    this.gql(
                        `mutation ($id: ID!) { deleteProduct(id: $id) { result } }`,
                        { id: product.id },
                        product.salesChannelToken,
                    ),
            ),
            ...deleteAll('deleteAdministrators', this.administratorIds),
            ...deleteAll('deleteRoles', this.roleIds),
            ...deleteEach('deleteStore', this.storeIds),
            ...deleteEach('deleteCustomerPool', this.customerPoolIds),
            ...deleteEach('deleteSeller', this.sellerIds),
            () => this.close(),
        ]);
    }
}

/**
 * Makes every page load of the page start in the Store, for an administrator of several Stores who
 * works in that one. A global administrator always works in all Stores: open a page in a Store with
 * the `store` search param instead. Call it before the first navigation. The session becomes active
 * in the Store, so use it with withOwnSession for a Store which is deleted afterwards.
 */
export async function startInStore(page: Page, storeId: string) {
    await page.addInitScript(
        ({ key, settingsKey, activeScope }) => {
            localStorage.setItem(key, JSON.stringify(activeScope));
            const settings = JSON.parse(localStorage.getItem(settingsKey) ?? '{}');
            localStorage.setItem(settingsKey, JSON.stringify({ ...settings, activeScope }));
        },
        {
            key: LS_KEY_ACTIVE_SCOPE,
            settingsKey: LS_KEY_USER_SETTINGS,
            activeScope: { kind: 'STORE', storeId },
        },
    );
}

/**
 * Makes the page work as in an installation with one Store, the default Store: it lists no other
 * Store and only the Seller that every server has, and a request in All Stores works in the default
 * Store. The Stores and Sellers which other tests create and delete meanwhile then change nothing for
 * the page. Call it before the first navigation.
 *
 * Returns the numbers that decide which pages the sidebar shows. A test can change them, and the page
 * gets them when it asks for them again.
 */
export async function showOnlyDefaultStore(page: Page) {
    const scopeSummary = {
        storeCount: 1,
        marketCount: 1,
        salesChannelCount: 1,
        sellerCount: 1,
        priceListCount: 0,
    };
    await page.route('**/admin-api**', async route => {
        const request = route.request();
        const body = request.postData() ?? '';
        if (/query (ScopeStores|ScopeStoreOptions)\(/.test(body)) {
            const { query, variables } = JSON.parse(body);
            const options = { ...variables.options, filter: { id: { eq: DEFAULT_STORE_ID } } };
            return route.fallback({ postData: { query, variables: { options } } });
        }
        if (body.includes('query ScopeSellers(')) {
            const { query, variables } = JSON.parse(body);
            const options = { ...variables.options, filter: { id: { eq: DEFAULT_SELLER_ID } } };
            return route.fallback({ postData: { query, variables: { options } } });
        }
        if (body.includes('query ScopeSummary')) {
            return route.fulfill({ json: { data: { scopeSummary } } });
        }
        const headers = { 'vendure-store': DEFAULT_STORE_ID, ...request.headers() };
        if (body.includes('query ActiveScope') && !request.headers()['vendure-store']) {
            try {
                const response = await route.fetch({ headers });
                const json = await response.json();
                if (json.data) {
                    // All Stores, also when there is only one
                    json.data.activeScope.isGlobal = true;
                }
                return await route.fulfill({ response, json });
            } catch (error) {
                // The test can end, and close the page, before the answer is here
                if (/has been closed|Test ended/.test(String(error))) return;
                throw error;
            }
        }
        return route.fallback({ headers });
    });
    return scopeSummary;
}
