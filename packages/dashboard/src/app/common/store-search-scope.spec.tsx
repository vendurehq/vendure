import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StoreSearchScope, useLocalStoreSearch, useSetStoreSearch } from './store-search-scope.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    search: {} as Record<string, unknown>,
    navigate: vi.fn(),
    provider: undefined as any,
    localScope: undefined as any,
}));
vi.mock('@tanstack/react-router', () => ({
    useSearch: ({ select }: { select: (search: Record<string, unknown>) => unknown }) => select(mocks.search),
    useNavigate: () => mocks.navigate,
}));
vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({
    LocalScopeProvider: (props: { children: ReactNode }) => {
        mocks.provider = props;
        return props.children;
    },
}));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({
    useLocalScope: () => mocks.localScope,
}));

describe('StoreSearchScope', () => {
    let root: ReturnType<typeof createRoot>;

    beforeEach(() => {
        mocks.navigate.mockReset();
        mocks.provider = undefined;
        root = createRoot(document.createElement('div'));
    });

    afterEach(() => act(() => root.unmount()));

    const render = (search: Record<string, unknown>) => {
        mocks.search = search;
        act(() => root.render(<StoreSearchScope>page</StoreSearchScope>));
    };

    // OSS-2005 — a page reads its Store from its link, also on a route without validateStoreSearch
    it('runs the page in the Store of the `store` param, also when the router parsed it to a number', () => {
        render({ store: 2 });
        expect(mocks.provider.scope).toEqual({ kind: 'STORE', storeId: '2' });

        render({ store: 'all' });
        expect(mocks.provider.scope).toEqual({ kind: 'GLOBAL' });

        render({});
        expect(mocks.provider.scope).toBeUndefined();
    });

    it('sets the `store` param of a picked Store and goes back to the first page', () => {
        render({ store: '2', page: 3, sort: 'name' });
        act(() => mocks.provider.onScopeChange({ kind: 'STORE', storeId: '5' }));

        const { to, search } = mocks.navigate.mock.lastCall![0];
        expect(to).toBe('.');
        expect(search({ store: '2', page: 3, sort: 'name' })).toEqual({
            store: '5',
            page: undefined,
            sort: 'name',
        });
    });

    it('removes the `store` param without a scope', () => {
        let setStoreSearch: ReturnType<typeof useSetStoreSearch> | undefined;
        function Probe() {
            setStoreSearch = useSetStoreSearch();
            return null;
        }
        act(() => root.render(<Probe />));
        setStoreSearch?.(undefined);

        const { search } = mocks.navigate.mock.lastCall![0];
        expect(search({ store: '2', page: 3, sort: 'name' })).toEqual({
            store: undefined,
            page: undefined,
            sort: 'name',
        });
    });
});

describe('useLocalStoreSearch', () => {
    let root: ReturnType<typeof createRoot>;
    let result: ReturnType<typeof useLocalStoreSearch>;

    function Probe() {
        result = useLocalStoreSearch();
        return null;
    }

    beforeEach(() => {
        root = createRoot(document.createElement('div'));
    });

    afterEach(() => act(() => root.unmount()));

    const render = (localScope: unknown) => {
        mocks.localScope = localScope;
        act(() => root.render(<Probe />));
        return result;
    };

    // OSS-2005 — a row link opens its record in the Store which lists it
    it("gives a link the Store of the page's rows, and nothing in the Dashboard's scope", () => {
        expect(render({ scope: { kind: 'STORE', storeId: '2' } })).toEqual({ store: '2' });
        expect(render({ scope: { kind: 'GLOBAL' } })).toEqual({ store: 'all' });
        expect(render({ scope: { kind: 'SELLER', sellerId: '3' } })).toBeUndefined();
        expect(render(undefined)).toBeUndefined();
    });
});
