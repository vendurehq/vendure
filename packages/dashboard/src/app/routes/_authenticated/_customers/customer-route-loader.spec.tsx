import { QueryClient } from '@tanstack/react-query';
import { print } from 'graphql';
import { uiConfig } from 'virtual:vendure-ui-config';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.hoisted(() => vi.fn());

vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal()),
    createFileRoute: () => (options: object) => ({ options }),
}));
// The Lingui macros compile to this module
vi.mock('@lingui/react', () => ({ Trans: () => null, useLingui: () => ({ _: () => '' }) }));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query }, WITHOUT_SCOPE_HEADERS: {} }));

import { Route } from './customers_.$id.js';

const { storeHeaderKey } = uiConfig.api;
const loader = (Route as unknown as { options: { loader: (args: object) => Promise<unknown> } }).options
    .loader;

/** Store 2 and Store 9 may read customers. Store 3 is not in the role assignments. */
const storeAdmin = {
    global: [],
    stores: [
        { storeId: '2', permissions: ['ReadCustomer'] },
        { storeId: '9', permissions: ['ReadCustomer'] },
    ],
    sellers: [],
};

const isScopeCheck = (document: any) => print(document).includes('activeScope');
const customerReads = () => query.mock.calls.filter(([document]) => !isScopeCheck(document));

// OSS-2005 — a customer link with a Store the administrator cannot use opens the customer in the
// Dashboard's scope, as the page's LocalScopeProvider does
describe('the customer route loader', () => {
    let queryClient: QueryClient;

    beforeEach(() => {
        queryClient = new QueryClient();
        // The server refuses Store 9, as for a deleted Store, and answers in any other scope
        query.mockReset().mockImplementation(async (document: any, _variables: unknown, headers?: object) => {
            if (!isScopeCheck(document)) {
                return { customer: { id: '5', firstName: 'Terry', lastName: 'Trade' } };
            }
            if (headers && (headers as Record<string, string>)[storeHeaderKey] === '9') {
                throw { message: 'No Store 9', extensions: { code: 'ENTITY_NOT_FOUND' } };
            }
            return { activeScope: { isGlobal: false, store: null, market: null, seller: null } };
        });
    });

    function load(store: string) {
        return loader({
            context: { queryClient, auth: { scopes: storeAdmin, isAuthenticated: true } },
            params: { id: '5' },
            location: { search: { store } },
        });
    }

    const pageQueryKeys = () =>
        queryClient
            .getQueryCache()
            .findAll({ queryKey: ['DetailPage'] })
            .map(entry => entry.queryKey.at(-1));

    it("reads the customer in the link's Store", async () => {
        await load('2');

        expect(customerReads().map(([, , headers]) => headers)).toEqual([{ [storeHeaderKey]: '2' }]);
        expect(pageQueryKeys()).toEqual(['local-scope:STORE:2::']);
    });

    it.each([
        ["the role assignments don't cover", '3'],
        ['the server refuses', '9'],
    ])("reads the customer in the Dashboard's scope when %s the link's Store", async (_, store) => {
        await expect(load(store)).resolves.toBeDefined();

        expect(customerReads().map(([, , headers]) => headers)).toEqual([undefined]);
        expect(pageQueryKeys()).toEqual([{ id: '5' }]);
    });
});
