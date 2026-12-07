import { type Browser } from '@playwright/test';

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

    /** Creates a Store whose code and Channel token are both `code`. */
    async createStore(code: string): Promise<string> {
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
        for (const id of this.sellerIds) {
            await this.gql(`mutation ($id: ID!) { deleteSeller(id: $id) { result } }`, { id });
        }
        await this.close();
    }
}
