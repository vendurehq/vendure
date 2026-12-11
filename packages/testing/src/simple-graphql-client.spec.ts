import { describe, expect, it, vi } from 'vitest';

import { SimpleGraphQLClient } from './simple-graphql-client';

function buildClient(loginPayload: Record<string, unknown>) {
    const client = new SimpleGraphQLClient(
        {
            apiOptions: {},
            authOptions: { authTokenHeaderKey: 'vendure-auth-token' },
        } as any,
        'http://localhost:3000/admin-api',
    );
    let nextPayload = loginPayload;
    const querySpy = vi.spyOn(client, 'query').mockImplementation((doc: any) => {
        const source = doc?.loc?.source?.body ?? '';
        if (source.includes('logout')) {
            return Promise.resolve({ logout: { success: true } });
        }
        client.setAuthToken('session-token');
        return Promise.resolve({ login: nextPayload });
    });
    return {
        client,
        querySpy,
        setNextLoginPayload: (payload: Record<string, unknown>) => {
            nextPayload = payload;
        },
    };
}

describe('SimpleGraphQLClient single-Store auto-scoping', () => {
    it('auto-sets the Store header for a single-Store admin and clears it on logout or user switch', async () => {
        const { client, setNextLoginPayload } = buildClient({
            id: '2',
            identifier: 'store-a@example.com',
            scopes: {
                global: [],
                stores: [{ storeId: 'T_2', permissions: ['ReadCatalog'] }],
                sellers: [],
            },
        });

        await client.asUserWithCredentials('store-a@example.com', 'pw');
        expect(client.getStoreHeader()).toBe('T_2');

        // Switching to a global admin clears the auto-scoped Store header.
        setNextLoginPayload({
            id: '1',
            identifier: 'superadmin',
            scopes: {
                global: ['SuperAdmin'],
                stores: [],
                sellers: [],
            },
        });
        await client.asUserWithCredentials('superadmin', 'pw');
        expect(client.getStoreHeader()).toBeUndefined();

        // Auto-scope again, then verify asAnonymousUser() clears it.
        setNextLoginPayload({
            id: '2',
            identifier: 'store-a@example.com',
            scopes: {
                global: [],
                stores: [{ storeId: 'T_2', permissions: ['ReadCatalog'] }],
                sellers: [],
            },
        });
        await client.asUserWithCredentials('store-a@example.com', 'pw');
        expect(client.getStoreHeader()).toBe('T_2');

        await client.asAnonymousUser();
        expect(client.getStoreHeader()).toBeUndefined();
    });

    it('preserves an explicitly set Store header when logging in as a single-Store admin', async () => {
        const { client } = buildClient({
            id: '2',
            identifier: 'store-a@example.com',
            scopes: {
                global: [],
                stores: [{ storeId: 'T_2', permissions: ['ReadCatalog'] }],
                sellers: [],
            },
        });

        client.setStoreHeader('T_3');
        await client.asUserWithCredentials('store-a@example.com', 'pw');
        expect(client.getStoreHeader()).toBe('T_3');
    });

    it('clears the auto-scoped Store header when setSalesChannelToken is called afterwards, while keeping an explicit Store header', async () => {
        const { client } = buildClient({
            id: '2',
            identifier: 'store-a@example.com',
            scopes: {
                global: [],
                stores: [{ storeId: 'T_2', permissions: ['ReadCatalog'] }],
                sellers: [],
            },
        });

        await client.asUserWithCredentials('store-a@example.com', 'pw');
        expect(client.getStoreHeader()).toBe('T_2');

        client.setSalesChannelToken('other-token');
        expect(client.getStoreHeader()).toBeUndefined();

        client.setStoreHeader('T_2');
        client.setSalesChannelToken('another-token');
        expect(client.getStoreHeader()).toBe('T_2');
    });

    it('keeps setChannelToken() as a deprecated alias that sets the same SalesChannel token', () => {
        const { client } = buildClient({ id: '1', identifier: 'superadmin' });

        client.setSalesChannelToken('token-a');
        expect(client.getSalesChannelToken()).toBe('token-a');

        client.setChannelToken('token-b');
        expect(client.getSalesChannelToken()).toBe('token-b');

        client.setSalesChannelToken(null);
        expect(client.getSalesChannelToken()).toBeNull();
    });
});
