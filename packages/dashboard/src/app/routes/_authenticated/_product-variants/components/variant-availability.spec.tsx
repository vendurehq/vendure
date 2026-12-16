import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/dom';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VariantAvailability } from './variant-availability.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { query, role } = vi.hoisted(() => ({
    query: vi.fn(),
    role: { permissions: true, scope: 'GLOBAL' as 'GLOBAL' | 'STORE' | 'SELLER' },
}));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query }, WITHOUT_SCOPE_HEADERS: { global: '1' } }));
vi.mock('@/vdb/hooks/use-auth.js', () => ({ useAuth: () => ({ user: { id: 'editor' } }) }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({ scope: { kind: role.scope, storeId: 'eu' }, isLoading: false }),
}));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({
        permissionsLoaded: true,
        hasPermissions: () => role.permissions,
        hasGlobalPermissions: () => role.permissions && role.scope === 'GLOBAL',
    }),
}));
// Each link shows where it leads, so a test can read the fix it offers.
vi.mock('@tanstack/react-router', () => ({
    Link: ({
        to,
        params,
        search,
        hash,
        children,
        ...props
    }: {
        to: string;
        params?: Record<string, string>;
        search?: Record<string, string>;
        hash?: string;
        children?: ReactNode;
    }) => {
        const path = to.replace(/\$(\w+)/g, (_, name: string) => params?.[name] ?? '');
        const query = new URLSearchParams(search).toString();
        return (
            <a {...props} href={path + (query ? `?${query}` : '') + (hash ? `#${hash}` : '')}>
                {children}
            </a>
        );
    },
}));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

const web = { id: 'web', code: 'web', isDefault: true, allowedMarkets: [] };
const stores = {
    totalItems: 3,
    items: [
        {
            status: 'LISTED',
            store: {
                id: 'eu',
                code: 'europe',
                markets: {
                    totalItems: 4,
                    items: [
                        { id: 'fr', code: 'france', currencyCode: 'EUR' },
                        { id: 'ch', code: 'switzerland', currencyCode: 'CHF' },
                        { id: 'at', code: 'austria', currencyCode: 'EUR' },
                        { id: 'gb', code: 'uk', currencyCode: 'GBP' },
                    ],
                },
                salesChannels: {
                    totalItems: 1,
                    items: [
                        {
                            ...web,
                            allowedMarkets: ['fr', 'ch', 'at'].map(id => ({ id, code: id })),
                        },
                    ],
                },
            },
        },
        {
            status: 'NOT_LISTED',
            store: {
                id: 'us',
                code: 'americas',
                markets: { totalItems: 1, items: [{ id: 'us', code: 'usa', currencyCode: 'USD' }] },
                salesChannels: { totalItems: 1, items: [web] },
            },
        },
        {
            status: 'LISTED',
            store: {
                id: 'no',
                code: 'nordics',
                markets: { totalItems: 1, items: [{ id: 'se', code: 'sweden', currencyCode: 'SEK' }] },
                salesChannels: { totalItems: 1, items: [web] },
            },
        },
    ],
};

function preview(marketId: string, current: Record<string, unknown>) {
    return { marketId, salesChannelId: 'web', current };
}

function forbidden() {
    return Object.assign(new Error('Forbidden'), { extensions: { code: 'FORBIDDEN' } });
}

// OSS-2004: explain on the variant page why the variant cannot sell, and link to the fix
describe('VariantAvailability', () => {
    let container: HTMLDivElement;
    let root: Root;
    let client: QueryClient;

    beforeEach(() => {
        vi.resetAllMocks();
        Object.assign(role, { permissions: true, scope: 'GLOBAL' });
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        query.mockImplementation(async (_document: unknown, variables: Record<string, any>) => {
            if (variables.id) {
                return { productVariantStoreListings: stores };
            }
            const { selections } = variables.input;
            if (selections[0].storeId === 'no') {
                throw forbidden();
            }
            return {
                previewBuyerPrices: [
                    preview('fr', { status: 'PRICED', isPurchasable: true }),
                    preview('ch', { status: 'MISSING', isPurchasable: false, reason: 'PRICE_MISSING' }),
                    preview('at', { status: 'UNAVAILABLE', isPurchasable: false, reason: 'MARKET_EXCLUDED' }),
                ],
            };
        });
    });

    afterEach(() => {
        act(() => root.unmount());
        client.clear();
        container.remove();
    });

    async function render(unsaved = false) {
        await act(async () => {
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <VariantAvailability variantId="v1" productId="p1" revision={0} unsaved={unsaved} />
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
    }

    const row = (testId: string) => screen.getByTestId(testId);
    const link = (testId: string, name: string) => within(row(testId)).getByRole('link', { name });

    it('previews each Market of each Store that has the variant, as a guest of the shop', async () => {
        await render();
        await waitFor(() => expect(row('availability-row-europe-france')).toBeTruthy());
        const previews = query.mock.calls.filter(([, variables]) => variables.input);
        expect(previews.map(([, variables]) => variables.input)).toEqual([
            {
                selections: ['fr', 'ch', 'at'].map(marketId => ({
                    productVariantId: 'v1',
                    storeId: 'eu',
                    marketId,
                    salesChannelId: 'web',
                })),
            },
            {
                selections: [{ productVariantId: 'v1', storeId: 'no', marketId: 'se', salesChannelId: 'web' }],
            },
        ]);
        expect(row('availability-row-europe-france').dataset.outcome).toBe('purchasable');
    });

    it('links a missing price to the price card of the variant', async () => {
        await render();
        await waitFor(() => expect(row('availability-row-europe-switzerland')).toBeTruthy());
        expect(row('availability-row-europe-switzerland').textContent).toContain(
            'There is no price in CHF, the currency of this Market.',
        );
        expect(link('availability-row-europe-switzerland', 'Add a price').getAttribute('href')).toBe(
            '/product-variants/v1#variant-prices',
        );
    });

    it('links an excluding Market to its page, which returns to the variant', async () => {
        await render();
        await waitFor(() => expect(row('availability-row-europe-austria')).toBeTruthy());
        expect(row('availability-row-europe-austria').dataset.outcome).toBe('MARKET_EXCLUDED');
        expect(link('availability-row-europe-austria', 'Open the Market').getAttribute('href')).toBe(
            '/markets/at?variantId=v1',
        );
    });

    it('links a Market that no sales channel sells into to its Store', async () => {
        await render();
        await waitFor(() => expect(row('availability-row-europe-uk')).toBeTruthy());
        expect(row('availability-row-europe-uk').dataset.outcome).toBe('no-sales-channel');
        expect(link('availability-row-europe-uk', 'Open the Store').getAttribute('href')).toBe(
            '/stores/eu?variantId=v1',
        );
    });

    it('links a Store without the variant to the Stores card', async () => {
        await render();
        await waitFor(() => expect(row('availability-row-americas-store')).toBeTruthy());
        expect(link('availability-row-americas-store', 'List it under Stores').getAttribute('href')).toBe(
            '/product-variants/v1#variant-stores',
        );
    });

    it('shows a refused Store as an access problem, and the other Stores still', async () => {
        await render();
        await waitFor(() => expect(screen.getByTestId('availability-forbidden-nordics')).toBeTruthy());
        expect(screen.queryByTestId('availability-row-nordics-sweden')).toBeNull();
        expect(row('availability-row-europe-france')).toBeTruthy();
        expect(query.mock.calls.filter(([, variables]) => variables.input?.selections[0].storeId === 'no'))
            .toHaveLength(1);
    });

    it('asks nothing of the server when the role cannot run the check', async () => {
        role.permissions = false;
        await render();
        expect(screen.getByText('Your role cannot check where this variant sells.')).toBeTruthy();
        expect(query).not.toHaveBeenCalled();
    });

    it('says when the page holds changes the answers do not include', async () => {
        await render(true);
        await waitFor(() => expect(row('availability-row-europe-france')).toBeTruthy());
        expect(screen.getByText('This shows the saved variant. Save your changes to check them.')).toBeTruthy();
    });
});
