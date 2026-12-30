import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ALL_SETTINGS = ['ReadSettings', 'CreateSettings'];

const state = vi.hoisted(() => ({
    storeCount: 1,
    /** The role assignments cover all Stores. */
    isGlobal: true,
    permissions: [] as string[],
    scope: { kind: 'GLOBAL' } as object,
    countries: ['Germany'],
    markets: 1,
    salesChannels: 1,
    api: vi.fn(),
}));

vi.mock('@/vdb/graphql/api.js', () => ({
    api: { query: (_document: unknown, variables: unknown) => state.api(variables) },
}));
vi.mock('@/vdb/hooks/use-store-count.js', () => ({ useStoreCount: () => state.storeCount }));
vi.mock('@/vdb/hooks/use-auth.js', () => ({ useAuth: () => ({ scopes: undefined }) }));
vi.mock('@/vdb/utils/scope-permissions.js', () => ({
    getPermissionsInStore: () => new Set(state.permissions),
}));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({ scope: state.scope, coverage: { global: state.isGlobal } }),
}));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({
        hasPermissions: (list: string[]) => list.some(name => state.permissions.includes(name)),
    }),
}));
vi.mock('@tanstack/react-router', () => ({
    Link: ({
        to,
        params,
        search,
        children,
        ...props
    }: {
        to: string;
        params: { id: string };
        search: { store: string };
        children?: ReactNode;
    }) => (
        <a href={`${to.replace('$id', params.id)}?store=${search.store}`} {...props}>
            {children}
        </a>
    ),
}));

import { useStoreSetup } from '../hooks/use-store-setup.js';

import { StoreSellingIn } from './store-selling-in.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const showTables = vi.fn();

function StoreBlocks() {
    const { isSimple, market } = useStoreSetup('1');
    return isSimple ? (
        <StoreSellingIn storeId="1" market={market} onShowTables={showTables} />
    ) : (
        <p>Tables</p>
    );
}

describe('the Markets of a Store', () => {
    let container: HTMLDivElement;
    let root: Root;
    let client: QueryClient;

    beforeEach(() => {
        Object.assign(state, {
            storeCount: 1,
            isGlobal: true,
            permissions: ALL_SETTINGS,
            scope: { kind: 'GLOBAL' },
            countries: ['Germany'],
            markets: 1,
            salesChannels: 1,
        });
        showTables.mockReset();
        state.api.mockReset().mockImplementation(async ({ canReadSalesChannels }) => ({
            store: {
                markets: {
                    items: [
                        { id: '5', currencyCode: 'EUR', countries: state.countries.map(name => ({ name })) },
                    ],
                    totalItems: state.markets,
                },
                ...(canReadSalesChannels ? { salesChannels: { totalItems: state.salesChannels } } : {}),
            },
        }));
        container = document.body.appendChild(document.createElement('div'));
        root = createRoot(container);
        client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
    });

    afterEach(() => {
        act(() => root.unmount());
        client.clear();
        container.remove();
    });

    async function render() {
        await act(async () =>
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                        <StoreBlocks />
                    </I18nProvider>
                </QueryClientProvider>,
            ),
        );
        await act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
    }
    const text = () => container.textContent;

    it('are a line with a link to the Market in a shop with one Store, Market and Sales Channel', async () => {
        await render();
        expect(text()).toBe('Selling in Germany (EUR)Add country / storefront');
        expect(container.querySelector('a')?.getAttribute('href')).toBe('/markets/5?store=1');
        act(() => container.querySelector('button')?.click());
        expect(showTables).toHaveBeenCalledOnce();
    });

    it.each([
        [[], 'Selling in all countries (EUR)'],
        [['Germany', 'Austria', 'Italy'], 'Selling in Germany, Austria, Italy (EUR)'],
        [['Germany', 'Austria', 'Italy', 'France', 'Spain'], 'Selling in Germany, Austria, Italy +2 (EUR)'],
    ])('name the countries %j', async (countries, expected) => {
        state.countries = countries;
        await render();
        expect(container.querySelector('p')?.textContent).toBe(expected);
    });

    it.each([{ markets: 2 }, { salesChannels: 2 }])('are tables with %j', async numbers => {
        Object.assign(state, numbers);
        await render();
        expect(text()).toBe('Tables');
    });

    it('are tables without a request in a shop with several Stores', async () => {
        state.storeCount = 2;
        await render();
        expect(text()).toBe('Tables');
        expect(state.api).not.toHaveBeenCalled();
    });

    it('are tables for an administrator of one Store, who can not see whether there are others', async () => {
        state.isGlobal = false;
        await render();
        expect(text()).toBe('Tables');
        expect(state.api).not.toHaveBeenCalled();
    });

    it('are tables when the line can not be loaded, because each table has its own error', async () => {
        state.api.mockRejectedValue(new Error('offline'));
        await render();
        expect(text()).toBe('Tables');
    });

    it('wait for a new answer after a visit to another page, where a Market can be added', async () => {
        client.setDefaultOptions({ queries: { gcTime: 60_000, staleTime: 60_000 } });
        await render();
        expect(text()).toContain('Selling in Germany (EUR)');

        await act(async () => root.render(null));
        const answer = Promise.withResolvers<unknown>();
        state.api.mockReturnValue(answer.promise);
        await render();
        expect(text()).not.toContain('Selling in');
        expect(text()).not.toBe('Tables');

        await act(async () => answer.resolve({ store: { markets: { items: [], totalItems: 2 } } }));
        await render();
        expect(text()).toBe('Tables');
    });

    it('are tables for a Store that the server does not return', async () => {
        state.api.mockResolvedValue({ store: null });
        await render();
        expect(text()).toBe('Tables');
    });

    it('offer a reader the tables, and not another country', async () => {
        state.permissions = ['ReadSettings'];
        await render();
        expect(text()).toBe('Selling in Germany (EUR)Show Markets and Sales Channels');
    });

    it.each([
        { kind: 'STORE', storeId: '2' },
        { kind: 'SELLER', sellerId: '3', storeId: '1' },
    ])('are a line of text in the scope %j, in which the tables stay empty', async scope => {
        state.scope = scope;
        await render();
        expect(text()).toBe('Selling in Germany (EUR)');
        expect(container.querySelector('a, button')).toBeNull();
    });

    it('are a line of text for an administrator who can read neither table', async () => {
        state.permissions = ['ReadStore'];
        await render();
        expect(state.api).toHaveBeenCalledWith({ id: '1', canReadSalesChannels: false });
        expect(text()).toBe('Selling in Germany (EUR)');
        expect(container.querySelector('a, button')).toBeNull();
    });
});
