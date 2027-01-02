import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NavMenuItem, NavMenuSection } from '../../framework/nav-menu/nav-menu-extensions.js';
import type { ShopSummary } from '../../framework/nav-menu/unused-nav-entries.js';

const mocks = vi.hoisted(() => ({
    scope: { kind: 'GLOBAL' } as { kind: string } | undefined,
    storeCount: 1,
    permissionsLoaded: true,
    query: vi.fn(),
}));

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: mocks.query } }));
vi.mock('@/vdb/graphql/scope.graphql.js', () => ({ scopeSummaryDocument: 'summary' }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({ scope: mocks.scope }) }));
vi.mock('@/vdb/hooks/use-store-count.js', () => ({ useHasOnlyStore: () => mocks.storeCount === 1 }));
vi.mock('@/vdb/hooks/use-permissions.js', () => {
    const allow = () => true;
    const deny = () => false;
    return {
        usePermissions: () => ({
            hasPermissions: mocks.permissionsLoaded ? allow : deny,
            hasGlobalPermissions: mocks.permissionsLoaded ? allow : deny,
            permissionsLoaded: mocks.permissionsLoaded,
        }),
    };
});

import { useShopNavMenu } from './use-shop-nav-menu.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ONE_STORE: ShopSummary = {
    storeCount: 1,
    marketCount: 1,
    salesChannelCount: 1,
    sellerCount: 1,
    priceListCount: 0,
};

const MENU: Array<NavMenuSection | NavMenuItem> = [
    {
        id: 'settings',
        title: 'Settings',
        items: [
            { id: 'stores', title: 'Stores', url: '/stores' },
            { id: 'markets', title: 'Markets', url: '/markets' },
            { id: 'roles', title: 'Roles', url: '/roles' },
        ],
    },
];

const SMALL = ['Store', 'Roles'];
const FULL = ['Stores', 'Markets', 'Roles'];

let menu: typeof MENU;
let root: Root;
let queryClient: QueryClient;
/** The titles of each render, without repeats. */
let shown: string[][];

function Sidebar() {
    const [section] = useShopNavMenu(menu);
    const titles = 'items' in section ? (section.items ?? []).map(({ title }) => title) : [];
    if (shown.at(-1)?.join() !== titles.join()) shown.push(titles);
    return null;
}

const draw = () =>
    act(async () => {
        root.render(
            <QueryClientProvider client={queryClient}>
                <Sidebar />
            </QueryClientProvider>,
        );
    });

/** A page load. */
async function visit() {
    act(() => root.unmount());
    root = createRoot(document.createElement('div'));
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    shown = [];
    await draw();
    await vi.waitFor(() => act(async () => expect(queryClient.isFetching()).toBe(0)));
    // The query tells the page about its answer in a task of its own
    await act(() => new Promise(resolve => setTimeout(resolve)));
    return shown;
}

const answer = (summary: Partial<ShopSummary> = {}) =>
    mocks.query.mockImplementation(async () => ({ scopeSummary: { ...ONE_STORE, ...summary } }));

describe('useShopNavMenu', () => {
    beforeEach(() => {
        localStorage.clear();
        menu = MENU;
        root = createRoot(document.createElement('div'));
        Object.assign(mocks, { scope: { kind: 'GLOBAL' }, storeCount: 1, permissionsLoaded: true });
        mocks.query.mockReset();
        answer();
    });

    afterEach(() => act(() => root.unmount()));

    it('leaves out what a small shop does not use, and names its only Store', async () => {
        expect(await visit()).toEqual([SMALL]);
    });

    it('adds an entry once it is needed', async () => {
        await visit();
        answer({ marketCount: 2 });
        await act(async () => queryClient.invalidateQueries({ queryKey: ['scopeSummary'] }));
        await vi.waitFor(() => act(async () => expect(shown.at(-1)).toEqual(['Store', 'Markets', 'Roles'])));
    });

    it('shows the entries of the last visit from the first render', async () => {
        mocks.storeCount = 2;
        answer({ storeCount: 2, marketCount: 2 });
        // Nothing to go by yet: an entry comes in, and none goes away
        expect(await visit()).toEqual([['Stores', 'Roles'], FULL]);
        expect(await visit()).toEqual([FULL]);
    });

    it('waits for the permissions', async () => {
        mocks.storeCount = 2;
        answer({ storeCount: 2, marketCount: 2 });
        await visit();
        mocks.permissionsLoaded = false;
        expect(await visit()).toEqual([FULL]);
        mocks.permissionsLoaded = true;
        await draw();
        expect(shown).toEqual([FULL]);
    });

    it('shows every entry when the numbers can not be read', async () => {
        mocks.query.mockRejectedValue(new Error('refused'));
        expect((await visit()).at(-1)).toEqual(['Store', 'Markets', 'Roles']);
    });

    it('keeps the last numbers when they can not be read again', async () => {
        await visit();
        mocks.query.mockRejectedValue(new Error('offline'));
        await act(async () => queryClient.invalidateQueries({ queryKey: ['scopeSummary'] }));
        const states = () => queryClient.getQueryCache().getAll();
        await vi.waitFor(() => act(async () => expect(states()[0].state.status).toBe('error')));
        await draw();
        expect(shown).toEqual([SMALL]);
    });

    it('keeps the name of a page which an extension puts in the place of the Stores', async () => {
        const items = [{ id: 'stores', title: 'Stores', url: '/my-stores' }];
        menu = [{ id: 'settings', title: 'Settings', items }];
        expect(await visit()).toEqual([['Stores']]);
    });

    it('leaves nothing out for the staff of a Seller', async () => {
        Object.assign(mocks, { scope: { kind: 'SELLER' }, storeCount: 0 });
        expect(await visit()).toEqual([FULL]);
        expect(mocks.query).not.toHaveBeenCalled();
    });
});
