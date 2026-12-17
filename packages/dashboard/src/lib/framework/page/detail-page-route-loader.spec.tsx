import { QueryClient } from '@tanstack/react-query';
import { parse } from 'graphql';
import { uiConfig } from 'virtual:vendure-ui-config';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiQuery = vi.hoisted(() => vi.fn());

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: apiQuery }, WITHOUT_SCOPE_HEADERS: {} }));
vi.mock('@/vdb/framework/document-extension/extend-detail-form-query.js', () => ({
    extendDetailFormQuery: (doc: unknown) => ({ extendedQuery: doc }),
}));
vi.mock('../document-introspection/add-custom-fields.js', () => ({ addCustomFields: (doc: unknown) => doc }));
vi.mock('../document-introspection/get-document-structure.js', async importOriginal => ({
    ...(await importOriginal<object>()),
    getQueryTypeFieldInfo: () => ({ type: 'Thing' }),
}));

import { detailPageRouteLoader } from './detail-page-route-loader.js';

const { storeHeaderKey } = uiConfig.api;
const queryDocument = parse('query Thing($id: ID!) { thing(id: $id) { id name } }');
const storeOneAdmin = {
    global: [],
    stores: [
        { storeId: '1', permissions: ['ReadThing'] },
        { storeId: '4', permissions: ['ReadThing'] },
    ],
    sellers: [],
};

describe('detailPageRouteLoader()', () => {
    let queryClient: QueryClient;

    beforeEach(() => {
        queryClient = new QueryClient();
        // The page's scope query and the entity's query
        apiQuery
            .mockReset()
            .mockImplementation(async (document: unknown) =>
                document === queryDocument
                    ? { thing: { id: '5', name: 'Fern' } }
                    : { activeScope: { isGlobal: false, store: null, market: null, seller: null } },
            );
    });

    function load(localScope?: Parameters<typeof detailPageRouteLoader>[0]['localScope'], store?: string) {
        const loader = detailPageRouteLoader({ queryDocument, breadcrumb: () => [], localScope }) as any;
        return loader({
            context: { queryClient, auth: { scopes: storeOneAdmin, isAuthenticated: true } },
            params: { id: '5' },
            location: { search: { store } },
        });
    }

    const storeFromSearch = ({ search }: { search: { store?: string } }) =>
        search.store ? { kind: 'STORE' as const, storeId: search.store } : undefined;

    // OSS-2005 — the loader prefetches what the page reads in its LocalScopeProvider
    it("prefetches the entity in the page's scope, under the key the page reads", async () => {
        await load(storeFromSearch as any, '1');

        expect(apiQuery).toHaveBeenCalledWith(queryDocument, { id: '5' }, { [storeHeaderKey]: '1' });
        expect(
            queryClient
                .getQueryCache()
                .getAll()
                .map(entry => entry.queryKey)
                .filter(key => key[0] === 'DetailPage'),
        ).toEqual([['DetailPage', 'thing', { id: '5' }, 'local-scope:STORE:1::']]);
    });

    // OSS-2005 — a link to a deleted Store opens the page in the Dashboard's scope, as the provider does
    it("prefetches in the Dashboard's scope when the server refuses the page's Store", async () => {
        apiQuery.mockImplementation(async (document: unknown, _variables: unknown, headers?: object) => {
            if (headers && storeHeaderKey in headers) {
                throw { message: 'No Store 4', extensions: { code: 'ENTITY_NOT_FOUND' } };
            }
            return document === queryDocument ? { thing: { id: '5', name: 'Fern' } } : { activeScope: {} };
        });

        await expect(load(storeFromSearch as any, '4')).resolves.toBeDefined();

        expect(apiQuery).toHaveBeenCalledWith(queryDocument, { id: '5' }, undefined);
        expect(apiQuery).not.toHaveBeenCalledWith(queryDocument, expect.anything(), {
            [storeHeaderKey]: '4',
        });
        expect(queryClient.getQueryData(['DetailPage', 'thing', { id: '5' }])).toBeDefined();
    });

    it("prefetches in the Dashboard's scope for a Store the role assignments don't cover", async () => {
        await load(storeFromSearch as any, '9');

        expect(apiQuery).toHaveBeenCalledWith(queryDocument, { id: '5' }, undefined);
        expect(
            queryClient
                .getQueryCache()
                .getAll()
                .map(entry => entry.queryKey)
                .filter(key => key[0] === 'DetailPage'),
        ).toEqual([['DetailPage', 'thing', { id: '5' }]]);
    });

    it('prefetches as before for a route without a page scope', async () => {
        await load(undefined, '1');

        expect(apiQuery).toHaveBeenCalledWith(queryDocument, { id: '5' }, undefined);
        expect(
            queryClient
                .getQueryCache()
                .getAll()
                .map(entry => entry.queryKey)
                .filter(key => key[0] === 'DetailPage'),
        ).toEqual([['DetailPage', 'thing', { id: '5' }]]);
    });
});
