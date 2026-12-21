import { type Page } from '@playwright/test';

import { VENDURE_PORT } from '../constants.js';

const ADMIN_API = `http://localhost:${VENDURE_PORT}/admin-api`;

/** Thin wrapper around Playwright's request API with Vendure bearer-token auth. */
export class VendureAdminClient {
    private authToken: string | null = null;
    /**
     * @param options.salesChannelToken - the default of the `salesChannelToken` of `gql()`: a
     * client of a test about Store data, such as Orders, names the default Store
     */
    constructor(
        private page: Page,
        private options: { salesChannelToken?: string } = {},
    ) {}

    async login(username = 'superadmin', password = 'superadmin') {
        const response = await this.page.request.post(ADMIN_API, {
            data: {
                query: `mutation ($u: String!, $p: String!) {
                    login(username: $u, password: $p) {
                        ... on CurrentUser { id }
                        ... on ErrorResult { errorCode message }
                    }
                }`,
                variables: { u: username, p: password },
            },
        });
        this.authToken = response.headers()['vendure-auth-token'] ?? null;
        const json = await response.json();
        if (json.errors?.length) {
            throw new Error(`Login failed: ${String(json.errors[0].message)}`);
        }
    }

    /**
     * @param salesChannelToken - runs the operation in the Store of that SalesChannel (the
     * `vendure-sales-channel-token` header); without it, in the global scope.
     * @param headers - more request headers, such as the Seller header (`vendure-seller`).
     */
    async gql(
        query: string,
        variables?: Record<string, unknown>,
        salesChannelToken?: string,
        headers?: Record<string, string>,
    ) {
        if (!this.authToken) throw new Error('Call login() first');
        const response = await this.page.request.post(ADMIN_API, {
            headers: {
                Authorization: `Bearer ${this.authToken}`,
                ...((salesChannelToken ?? this.options.salesChannelToken)
                    ? { 'vendure-sales-channel-token': salesChannelToken ?? this.options.salesChannelToken }
                    : {}),
                ...headers,
            },
            data: { query, variables },
        });
        const newToken = response.headers()['vendure-auth-token'];
        if (newToken) this.authToken = newToken;
        const json = await response.json();
        if (json.errors?.length) {
            throw new Error(`GraphQL error: ${String(json.errors[0].message)}`);
        }
        return json.data;
    }

    /** Creates a Store whose default SalesChannel token is its code, using the seeded "Europe" zone. */
    async createStore(code: string): Promise<{ id: string; code: string }> {
        const { zones } = await this.gql(
            `query { zones(options: { filter: { name: { eq: "Europe" } } }) { items { id } } }`,
        );
        const zoneId = zones.items[0].id as string;
        const { createStore } = await this.gql(
            `mutation ($input: CreateStoreInput!) {
                createStore(input: $input) { id code }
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
                },
            },
        );
        return createStore;
    }

    async deleteStore(id: string) {
        await this.gql(`mutation ($id: ID!) { deleteStore(id: $id) { result } }`, { id });
    }
}
