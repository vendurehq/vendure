import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cloneElement, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StoreOverviewTable } from './store-overview-table.js';

const store = (id: number) => ({
    id: String(id),
    code: `store-${id}`,
    defaultMarket: { currencyCode: id === 2 ? 'CHF' : 'EUR' },
});
const makeStores = (count: number) => Array.from({ length: count }, (_, index) => store(index + 1));

const state = vi.hoisted(() => ({
    count: 3,
    selectedId: 1,
    /** The Store of the scope, while its data loads. */
    loadingId: undefined as number | undefined,
    permissions: ['ReadOrder'],
    /** A Store in which the administrator has no permissions. */
    closedStoreId: '',
    api: vi.fn(),
    listTerms: [] as string[],
}));

vi.mock('@/vdb/graphql/api.js', () => ({
    api: { query: (_document: unknown, variables: unknown) => state.api(variables) },
}));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        scope: { kind: 'STORE', storeId: String(state.loadingId ?? state.selectedId) },
        store: state.loadingId ? undefined : store(state.selectedId),
        stores: { items: makeStores(state.count), totalItems: state.count, isLoading: false },
    }),
}));
vi.mock('@/vdb/hooks/use-store-count.js', () => ({ useStoreCount: () => state.count }));
vi.mock('@/vdb/hooks/use-store-list-headers.js', () => ({ useStoreListHeaders: () => ({}) }));
vi.mock('@/vdb/hooks/use-auth.js', () => ({
    useAuth: () => ({ scopes: { global: { permissions: state.permissions }, stores: [], sellers: [] } }),
}));
vi.mock('@/vdb/utils/scope-permissions.js', () => ({
    getPermissionsInStore: (_scopes: unknown, storeId: string) =>
        new Set(storeId === state.closedStoreId ? [] : state.permissions),
}));
vi.mock('@/vdb/hooks/use-scope-lists.js', () => ({
    useScopeStoreList: (enabled: boolean, term: string) => {
        const items = enabled ? makeStores(state.count).filter(({ code }) => code.includes(term)) : [];
        return { items, totalItems: items.length, isLoading: false, hasNextPage: false };
    },
}));
vi.mock('@/vdb/hooks/use-local-format.js', () => ({
    useLocalFormat: () => ({
        formatCurrency: (value: number, currency: string) => `${currency} ${value}`,
        formatNumber: String,
    }),
}));
vi.mock('@/vdb/components/shared/store-code-label.js', () => ({
    useStoreCodeLabel: () => (code: string) => code,
}));
vi.mock('@uidotdev/usehooks', () => ({ useDebounce: (value: unknown) => value }));
vi.mock('@tanstack/react-router', () => ({
    Link: ({
        search,
        children,
        resetScroll: _resetScroll,
        to: _to,
        ...props
    }: {
        search: (previous: object) => { store: string };
        children?: ReactNode;
        resetScroll: boolean;
        to: string;
    }) => (
        <a href={`?store=${search({}).store}`} {...props}>
            {children}
        </a>
    ),
}));
vi.mock('@vendure-io/ui/components/molecules/data-table/data-table', () => ({
    DataTableRowLink: ({ render, children, ...props }: { render: ReactElement; children: ReactNode }) =>
        cloneElement(render, props, children),
}));

const summary = (id: number, orderCount: number, revenue: Array<[string, number]>) => ({
    store: store(id),
    orderCount,
    revenue: revenue.map(([currencyCode, totalWithTax]) => ({ currencyCode, totalWithTax })),
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe('StoreOverviewTable', () => {
    let container: HTMLDivElement;
    let root: Root;
    let queryClient: QueryClient;
    const december = { from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-28T00:00:00Z') };
    let dateRange = december;

    /** The answers arrive in timers, and the most orders are known before the other figures load. */
    const settle = async () => {
        for (let step = 0; step < 5; step++) {
            await act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
        }
        expect(queryClient.isFetching()).toBe(0);
    };
    const mount = () =>
        act(async () => {
            root.render(
                <QueryClientProvider client={queryClient}>
                    <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                        <StoreOverviewTable dateRange={dateRange} />
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
    const render = async () => {
        await mount();
        await settle();
    };
    const rows = () =>
        [...container.querySelectorAll('tbody tr')].map(row =>
            [...row.querySelectorAll('td')].map(cell => cell.textContent),
        );
    const names = () => rows().map(([name]) => name);
    const button = (text: string) =>
        [...container.querySelectorAll('button')].find(element => element.textContent?.includes(text));
    const click = async (text: string) => {
        await act(async () => button(text)!.click());
        await settle();
    };
    const search = async (term: string) => {
        const input = container.querySelector('input')!;
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        await act(async () => {
            setValue.call(input, term);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await settle();
    };

    beforeEach(() => {
        Object.assign(state, {
            count: 3,
            selectedId: 1,
            loadingId: undefined,
            permissions: ['ReadOrder'],
            closedStoreId: '',
        });
        dateRange = december;
        state.api.mockReset().mockImplementation(async ({ input }) => ({
            dashboardStoreSummaries: input.take
                ? [summary(8, 5, [['EUR', 700]]), summary(2, 3, [['CHF', 40]])]
                : input.storeIds.map((id: string) => summary(Number(id), 0, [])),
        }));
        queryClient = new QueryClient({
            defaultOptions: { queries: { retry: false, placeholderData: keepPreviousData } },
        });
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
    });

    it('shows each Store with its orders in its own currencies, and links to it', async () => {
        state.api.mockResolvedValue({
            dashboardStoreSummaries: [
                summary(2, 3, [
                    ['CHF', 9000],
                    ['EUR', 1200],
                ]),
                summary(1, 1, [['EUR', 500]]),
                summary(3, 0, []),
            ],
        });
        await render();

        expect(rows()).toEqual([
            ['store-1', 'EUR', 'EUR 500', '1'],
            ['store-2', 'CHF', 'CHF 9000EUR 1200', '3'],
            ['store-3', 'EUR', 'EUR 0', '0'],
        ]);
        expect(container.querySelector('[data-state="selected"]')?.textContent).toContain('store-1');
        expect(container.querySelectorAll('a')[1].getAttribute('href')).toBe('?store=2');
        expect(container.querySelector('input')).toBeNull();
        expect(button('Show')).toBeUndefined();
    });

    it('marks the row of a Store while that Store loads', async () => {
        await render();
        state.loadingId = 2;
        await render();
        expect(container.querySelector('[data-state="selected"]')?.textContent).toContain('store-2');
        expect(container.querySelector('[aria-current="true"]')?.textContent).toBe('store-2');
    });

    it('starts with the Stores with the most orders when there are more than six', async () => {
        state.count = 9;
        state.selectedId = 9;
        await render();
        expect(names()).toEqual([
            'store-8',
            'store-2',
            'store-1',
            'store-3',
            'store-4',
            'store-5',
            'store-9',
        ]);
        // Only the figures it does not have yet
        expect(state.api.mock.lastCall?.[0].input.storeIds).toEqual(['1', '3', '4', '5', '9']);

        // The Store that Home showed before keeps its row
        state.selectedId = 1;
        await render();
        expect(names()).toContain('store-9');

        // A search starts over with the selected Store
        await search('store-7');
        expect(names()).toEqual(['store-7']);
        await search('');
        expect(names()).not.toContain('store-9');
        expect(names()).toHaveLength(6);

        await click('Show');
        expect(names()).toEqual(makeStores(9).map(({ code }) => code));
        expect(button('Show')).toBeUndefined();
    });

    it('finds a Store by its name', async () => {
        state.count = 9;
        await render();
        await search('store-7');
        expect(names()).toEqual(['store-7']);
        await search('nothing');
        expect(container.textContent).toContain('No Stores found.');
    });

    it('asks for the Stores with the most orders only while it shows them', async () => {
        state.count = 9;
        await render();
        await search('store-7');
        state.api.mockClear();

        dateRange = { from: new Date('2026-11-01T00:00:00Z'), to: new Date('2026-11-30T00:00:00Z') };
        await render();
        expect(state.api.mock.calls.map(([{ input }]) => input.storeIds)).toEqual([['7']]);

        await search('');
        expect(state.api.mock.calls.filter(([{ input }]) => input.take)).toHaveLength(1);
        expect(names()[0]).toBe('store-8');
    });

    it('keeps the Stores when their orders do not load, and loads them again', async () => {
        const answer = state.api.getMockImplementation()!;
        state.api.mockRejectedValue(new Error('failed'));
        await render();
        expect(container.querySelector('[role="alert"]')).not.toBeNull();
        expect(rows()[0]).toEqual(['store-1', 'EUR', '—', '—']);

        state.api.mockImplementation(answer);
        await click('Retry');
        expect(container.querySelector('[role="alert"]')).toBeNull();
        expect(rows()[0]).toEqual(['store-1', 'EUR', 'EUR 0', '0']);
    });

    it('waits only for the figures of the Stores whose orders can be read', async () => {
        state.closedStoreId = '2';
        state.api.mockReturnValue(new Promise(() => undefined));
        await mount();
        const skeletons = [...container.querySelectorAll('tbody tr')].map(
            row => row.querySelectorAll('[data-slot="skeleton"]').length,
        );
        expect(skeletons).toEqual([2, 0, 2]);
        expect(rows()[1]).toEqual(['store-2', 'CHF', '—', '—']);
        expect(state.api).toHaveBeenCalledWith({
            input: expect.objectContaining({ storeIds: ['1', '3'] }),
        });
    });

    it('has no figures for an administrator who cannot read orders', async () => {
        state.permissions = ['ReadSettings'];
        await render();
        expect(rows()[0]).toEqual(['store-1', 'EUR']);
        expect(state.api).not.toHaveBeenCalled();
    });
});
