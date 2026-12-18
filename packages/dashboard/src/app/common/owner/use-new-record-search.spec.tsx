import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    search: {} as Record<string, unknown>,
    isGlobal: true,
}));

vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal()),
    useSearch: ({ select }: { select: (search: Record<string, unknown>) => unknown }) => select(mocks.search),
}));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({ isGlobal: mocks.isGlobal }) }));

import { useNewRecordSearch } from './use-new-record-search.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderSearch() {
    let result: unknown;
    function Probe() {
        result = useNewRecordSearch();
        return null;
    }
    const root = createRoot(document.createElement('div'));
    act(() => root.render(<Probe />));
    act(() => root.unmount());
    return result;
}

const ownerFilter = (...value: string[]) => ({ filters: [{ id: 'ownerFilter', value }] });

// OSS-2005 — "New" on a list filtered by one Store creates the record in that Store
describe('useNewRecordSearch()', () => {
    beforeEach(() => {
        mocks.isGlobal = true;
    });

    it("gives the Store of the list's Owner filter", () => {
        mocks.search = ownerFilter('store:3');
        expect(renderSearch()).toEqual({ store: '3' });
    });

    it.each([
        ['several owners', ownerFilter('store:3', 'store:4')],
        ['the Sellers', ownerFilter('seller')],
        ['the shared rows', ownerFilter('global')],
        ['no Owner filter', { filters: [{ id: 'name', value: 'Summer' }] }],
        ['no filters', {}],
    ])('gives no Store for %s', (_, search) => {
        mocks.search = search;
        expect(renderSearch()).toEqual({});
    });

    it('ignores an Owner filter kept in the URL outside the global scope', () => {
        mocks.isGlobal = false;
        mocks.search = ownerFilter('store:3');
        expect(renderSearch()).toEqual({});
    });
});
