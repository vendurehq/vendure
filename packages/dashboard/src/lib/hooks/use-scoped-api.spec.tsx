import { parse } from 'graphql';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiQuery = vi.hoisted(() => vi.fn());
const apiMutate = vi.hoisted(() => vi.fn());
const apiUpload = vi.hoisted(() => vi.fn());
const localScope = vi.hoisted(() => ({ value: undefined as unknown }));

vi.mock('@/vdb/graphql/api.js', () => ({
    api: { query: apiQuery, mutate: apiMutate, uploadWithProgress: apiUpload },
    WITHOUT_SCOPE_HEADERS: { 'x-vendure-dashboard-without-scope': '1' },
}));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => localScope.value }));

import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';

import { useScopedApi } from './use-scoped-api.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const document = parse('mutation AddNote($id: ID!) { addNote(id: $id) { id } }');
const storeTwo = { 'vendure-store': '2' };

function renderScopedApi(): typeof api {
    let scopedApi: typeof api | undefined;
    function Probe() {
        scopedApi = useScopedApi();
        return null;
    }
    const root = createRoot(window.document.createElement('div'));
    act(() => root.render(<Probe />));
    act(() => root.unmount());
    return scopedApi!;
}

describe('useScopedApi()', () => {
    beforeEach(() => {
        apiQuery.mockReset();
        apiUpload.mockReset();
        apiMutate
            .mockReset()
            .mockImplementation((_document, variables) =>
                variables ? Promise.resolve({}) : (vars: unknown) => vars,
            );
    });

    it('is the api client outside a page scope', () => {
        localScope.value = undefined;
        expect(renderScopedApi()).toBe(api);
    });

    // OSS-2005 — a component on a page with its own scope sends its requests in that scope
    describe("in a page's scope", () => {
        beforeEach(() => {
            localScope.value = { requestHeaders: storeTwo, queryKey: 'local-scope:STORE:2::' };
        });

        it("sends a query with the page's headers", () => {
            void renderScopedApi().query(document, { id: '1' });
            expect(apiQuery).toHaveBeenCalledWith(document, { id: '1' }, storeTwo);
        });

        it("sends a mutation with the page's headers, also in its curried form", () => {
            const scopedApi = renderScopedApi();
            void scopedApi.mutate(document, { id: '1' });
            expect(apiMutate).toHaveBeenLastCalledWith(document, { id: '1' }, storeTwo);

            scopedApi.mutate(document);
            expect(apiMutate).toHaveBeenLastCalledWith(document, undefined, storeTwo);
        });

        it("uploads with the page's headers", () => {
            const onProgress = vi.fn();
            void renderScopedApi().uploadWithProgress(document, { id: '1' }, { onProgress });
            expect(apiUpload).toHaveBeenCalledWith(document, { id: '1' }, { onProgress, headers: storeTwo });
        });

        it('sends the headers which choose a scope themselves alone', () => {
            const ownerHeaders = { 'vendure-store': '3' };
            const scopedApi = renderScopedApi();
            void scopedApi.query(document, { id: '1' }, ownerHeaders);
            void scopedApi.mutate(document, { id: '1' }, ownerHeaders);
            void scopedApi.query(document, { id: '1' }, WITHOUT_SCOPE_HEADERS);

            expect(apiQuery).toHaveBeenCalledWith(document, { id: '1' }, ownerHeaders);
            expect(apiMutate).toHaveBeenCalledWith(document, { id: '1' }, ownerHeaders);
            expect(apiQuery).toHaveBeenLastCalledWith(document, { id: '1' }, WITHOUT_SCOPE_HEADERS);
        });

        it("sends other headers which a request gives itself with the page's", () => {
            const pluginHeaders = { 'X-Plugin-Token': 'abc' };
            const scopedApi = renderScopedApi();
            void scopedApi.query(document, { id: '1' }, pluginHeaders);
            void scopedApi.mutate(document, { id: '1' }, new Headers(pluginHeaders));

            const sent = { 'vendure-store': '2', 'x-plugin-token': 'abc' };
            expect(apiQuery).toHaveBeenCalledWith(document, { id: '1' }, sent);
            expect(apiMutate).toHaveBeenCalledWith(document, { id: '1' }, sent);
        });
    });
});
