import { type Browser, type Page } from '@playwright/test';

import { LS_KEY_ACTIVE_SCOPE, LS_KEY_USER_SETTINGS } from '../../src/lib/storage-keys.js';

import { VendureAdminClient } from './vendure-admin-client.js';

/**
 * Creates and deletes the Stores, Sellers, Roles and Administrators that the role assignment
 * tests grant Roles at, through the Admin API. A Store is created as a Channel, which mirrors
 * it into a Store with the Channel's id.
 */
/** The password of the administrators that {@link ScopeFixtures.createAdministrator} creates. */
export const E2E_ADMIN_PASSWORD = 'test-password';

export class ScopeFixtures {
    readonly storeIds: string[] = [];
    readonly sellerIds: string[] = [];
    readonly roleIds: string[] = [];
    readonly administratorIds: string[] = [];
    readonly customerPoolIds: string[] = [];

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

    /** The id of the Store of the default Channel. */
    async defaultStoreId(): Promise<string> {
        const { activeChannel } = await this.gql(`query { activeChannel { id } }`);
        return activeChannel.id;
    }

    /**
     * Creates a Store whose code and Channel token are both `code`, with the given Store settings.
     */
    async createStore(
        code: string,
        settings: { globalCatalog?: 'ALL' | 'SELECTED'; poolId?: string } = {},
    ): Promise<string> {
        const { zones } = await this.gql(
            `query { zones(options: { filter: { name: { eq: "Europe" } } }) { items { id } } }`,
        );
        const zoneId = zones.items[0].id as string;
        const { createChannel } = await this.gql(
            `mutation ($input: CreateChannelInput!) {
                createChannel(input: $input) { ... on Channel { id } ... on ErrorResult { message } }
            }`,
            {
                input: {
                    code,
                    token: code,
                    defaultLanguageCode: 'en',
                    pricesIncludeTax: false,
                    defaultCurrencyCode: 'USD',
                    availableCurrencyCodes: ['USD'],
                    defaultTaxZoneId: zoneId,
                    defaultShippingZoneId: zoneId,
                },
            },
        );
        this.storeIds.push(createChannel.id);
        if (Object.keys(settings).length) {
            await this.gql(`mutation ($input: UpdateStoreInput!) { updateStore(input: $input) { id } }`, {
                input: { id: createChannel.id, ...settings },
            });
        }
        return createChannel.id;
    }

    /** Creates a Market in the Store whose Channel token is `storeCode`. */
    async createMarket(storeCode: string, code: string, currencyCode: string): Promise<string> {
        const { createMarket } = await this.gql(
            `mutation ($input: CreateMarketInput!) { createMarket(input: $input) { id } }`,
            { input: { code, currencyCode, defaultLanguageCode: 'en', pricesIncludeTax: false } },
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

    /** Deletes everything created, then closes the API client's browser context. */
    async cleanUp() {
        const deletions: Array<[string, string[]]> = [
            ['deleteAdministrators', this.administratorIds],
            ['deleteRoles', this.roleIds],
            ['deleteChannels', this.storeIds],
        ];
        for (const [mutation, ids] of deletions) {
            if (ids.length) {
                await this.gql(`mutation ($ids: [ID!]!) { ${mutation}(ids: $ids) { result } }`, { ids });
            }
        }
        for (const id of this.customerPoolIds) {
            await this.gql(`mutation ($id: ID!) { deleteCustomerPool(id: $id) { result } }`, { id });
        }
        for (const id of this.sellerIds) {
            await this.gql(`mutation ($id: ID!) { deleteSeller(id: $id) { result } }`, { id });
        }
        await this.close();
    }
}

/**
 * Makes every page load of the page start in the Store scope of the Store, as a switch to it
 * would. Call it before the first navigation. The session becomes active in the Store, so use it
 * with withOwnSession for a Store which is deleted afterwards.
 */
export async function startInStore(page: Page, storeId: string) {
    await startInScope(page, { kind: 'STORE', storeId });
}

/**
 * Makes every page load of the page start in the All Stores scope, as a switch to it would. Call
 * it before the first navigation.
 */
export async function startInAllStores(page: Page) {
    await startInScope(page, { kind: 'GLOBAL' });
}

async function startInScope(page: Page, scope: { kind: 'GLOBAL' } | { kind: 'STORE'; storeId: string }) {
    await page.addInitScript(
        ({ key, settingsKey, activeScope }) => {
            localStorage.setItem(key, JSON.stringify(activeScope));
            const settings = JSON.parse(localStorage.getItem(settingsKey) ?? '{}');
            localStorage.setItem(settingsKey, JSON.stringify({ ...settings, activeScope }));
        },
        { key: LS_KEY_ACTIVE_SCOPE, settingsKey: LS_KEY_USER_SETTINGS, activeScope: scope },
    );
}
