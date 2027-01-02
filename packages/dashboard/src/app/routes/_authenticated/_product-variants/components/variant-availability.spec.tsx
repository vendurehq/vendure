import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/dom';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    useAvailabilityRechecks,
    variantAvailabilityPreviewDocument,
    variantAvailabilityStoreDocument,
    variantAvailabilityStoresDocument,
} from './use-variant-availability.js';
import {
    OnlyStoreProblems,
    VariantAvailability,
    type VariantAvailabilityProps,
} from './variant-availability.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { query, role } = vi.hoisted(() => ({
    query: vi.fn(),
    role: { permissions: true, scope: 'GLOBAL' as 'GLOBAL' | 'STORE' | 'SELLER', hasStores: true },
}));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query }, WITHOUT_SCOPE_HEADERS: { global: '1' } }));
vi.mock('@/vdb/hooks/use-auth.js', () => ({ useAuth: () => ({ user: { id: 'editor' } }) }));
vi.mock('@/vdb/hooks/use-scope.js', () => ({
    useScope: () => ({
        scope: { kind: role.scope, storeId: 'eu' },
        store: role.scope === 'STORE' ? { id: 'eu', code: 'europe' } : undefined,
        stores: { items: role.hasStores ? [{ id: 'eu', code: 'europe' }] : [], hasNextPage: false },
        setScope: () => {},
        isLoading: false,
    }),
}));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({ permissionsLoaded: true, hasPermissions: () => role.permissions }),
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
const market = (id: string, code: string, currencyCode: string) => ({ id, code, currencyCode });
const details: Record<string, unknown> = {
    eu: {
        id: 'eu',
        markets: {
            totalItems: 4,
            items: [
                market('fr', 'france', 'EUR'),
                market('ch', 'switzerland', 'CHF'),
                market('at', 'austria', 'EUR'),
                market('gb', 'uk', 'GBP'),
            ],
        },
        salesChannels: {
            totalItems: 1,
            items: [{ ...web, allowedMarkets: ['fr', 'ch', 'at'].map(id => ({ id, code: id })) }],
        },
    },
    no: {
        id: 'no',
        markets: { totalItems: 1, items: [market('se', 'sweden', 'SEK')] },
        salesChannels: { totalItems: 1, items: [web] },
    },
};
let listings: Array<{ status: string; store: { id: string; code: string } }>;

function preview(marketId: string, current: Record<string, unknown>) {
    return { marketId, salesChannelId: 'web', current };
}

function forbidden() {
    return Object.assign(new Error('Forbidden'), { extensions: { code: 'FORBIDDEN' } });
}

const calls = (document: unknown) => query.mock.calls.filter(([d]) => d === document);

/** The page, which checks the variant again after a save. */
function Page({ revision, ...props }: VariantAvailabilityProps & { revision: number }) {
    useAvailabilityRechecks(props.variantId, revision);
    return <VariantAvailability {...props} />;
}

// OSS-2004: explain on the variant page why the variant cannot sell, and link to the fix
describe('VariantAvailability', () => {
    let container: HTMLDivElement;
    let root: Root;
    let client: QueryClient;

    beforeEach(() => {
        vi.resetAllMocks();
        Object.assign(role, { permissions: true, scope: 'GLOBAL', hasStores: true });
        listings = [
            { status: 'LISTED', store: { id: 'eu', code: 'europe' } },
            { status: 'NOT_LISTED', store: { id: 'us', code: 'americas' } },
            { status: 'NOT_LISTED', store: { id: 'ap', code: 'asia' } },
            { status: 'LISTED', store: { id: 'no', code: 'nordics' } },
        ];
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        // As in the app, which keeps the previous data of a query by default.
        client = new QueryClient({
            defaultOptions: { queries: { retry: false, placeholderData: keepPreviousData } },
        });
        query.mockImplementation(async (document: unknown, variables: Record<string, any>) => {
            if (document === variantAvailabilityStoresDocument) {
                return { productVariantStoreListings: { totalItems: listings.length, items: listings } };
            }
            if (document === variantAvailabilityStoreDocument) {
                return { store: details[variables.id] ?? { ...details.no, id: variables.id } };
            }
            const { selections } = variables.input;
            if (selections[0].storeId === 'no') {
                throw forbidden();
            }
            if (selections[0].storeId !== 'eu') {
                return {
                    previewBuyerPrices: [preview('se', { status: 'PRICED' })],
                };
            }
            return {
                previewBuyerPrices: [
                    preview('fr', { status: 'PRICED' }),
                    preview('ch', { status: 'MISSING', reason: 'PRICE_MISSING' }),
                    preview('at', { status: 'UNAVAILABLE', reason: 'NOT_IN_MARKET' }),
                ],
            };
        });
    });

    afterEach(() => {
        act(() => root.unmount());
        client.clear();
        container.remove();
    });

    async function render({
        unsaved = false,
        variantId = 'v1',
        revision = 0,
        purchasable = undefined as { isPurchasable: boolean; reason?: 'PRICE_MISSING' } | undefined,
        ...props
    }: Partial<VariantAvailabilityProps> & { revision?: number } = {}) {
        await act(async () => {
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <Page
                            variantId={variantId}
                            productId="p1"
                            revision={revision}
                            unsaved={unsaved}
                            purchasable={purchasable}
                            {...props}
                        />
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
        expect(calls(variantAvailabilityStoreDocument).map(([, variables]) => variables.id)).toEqual([
            'eu',
            'no',
        ]);
        expect(calls(variantAvailabilityPreviewDocument).map(([, variables]) => variables.input)).toEqual([
            {
                selections: ['fr', 'ch', 'at'].map(marketId => ({
                    productVariantId: 'v1',
                    storeId: 'eu',
                    marketId,
                    salesChannelId: 'web',
                })),
            },
            {
                selections: [
                    { productVariantId: 'v1', storeId: 'no', marketId: 'se', salesChannelId: 'web' },
                ],
            },
        ]);
        expect(row('availability-row-europe-france').dataset.outcome).toBe('purchasable');
    });

    it('names only the Markets with a problem on the card of the only Store', async () => {
        listings = listings.slice(0, 1);
        const renderProblems = () =>
            act(async () => {
                root.render(
                    <QueryClientProvider client={client}>
                        <I18nProvider i18n={i18n}>
                            <OnlyStoreProblems variantId="v1" productId="p1" />
                        </I18nProvider>
                    </QueryClientProvider>,
                );
            });
        await renderProblems();
        await waitFor(() => expect(row('availability-row-europe-switzerland')).toBeTruthy());
        expect(screen.queryByTestId('availability-row-europe-france')).toBeNull();
        expect(screen.queryByTestId('availability-row-europe-austria')).toBeNull();

        listings = [{ ...listings[0], status: 'PAUSED' }];
        client.clear();
        await renderProblems();
        await waitFor(() => expect(container.textContent).toBe(''));
    });

    it('links a missing price to the price card of the variant', async () => {
        await render();
        await waitFor(() => expect(row('availability-row-europe-switzerland')).toBeTruthy());
        expect(row('availability-row-europe-switzerland').textContent).toContain(
            'The variant has a price in this Store, but not in the currency of this Market.',
        );
        expect(link('availability-row-europe-switzerland', 'Add a price in CHF').getAttribute('href')).toBe(
            '/product-variants/v1#variant-prices',
        );
    });

    it('links an excluding Market to its page, which returns to the variant', async () => {
        await render();
        await waitFor(() => expect(row('availability-row-europe-austria')).toBeTruthy());
        expect(row('availability-row-europe-austria').dataset.outcome).toBe('NOT_IN_MARKET');
        // The same sentence as the purchasable status of the variant list.
        expect(row('availability-row-europe-austria').textContent).toContain(
            'The assortment of this Market does not offer the variant.',
        );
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

    it('gives each row of a Market whose sales channels disagree a test id of its own', async () => {
        const answer = query.getMockImplementation()!;
        query.mockImplementation(async (document: unknown, variables: Record<string, any>) => {
            if (document === variantAvailabilityStoreDocument && variables.id === 'eu') {
                const allowsFrance = { allowedMarkets: [{ id: 'fr', code: 'fr' }] };
                return {
                    store: {
                        ...(details.eu as object),
                        markets: { totalItems: 1, items: [market('fr', 'france', 'EUR')] },
                        salesChannels: {
                            totalItems: 2,
                            items: [
                                { ...web, ...allowsFrance },
                                { id: 'app', code: 'app', isDefault: false, ...allowsFrance },
                            ],
                        },
                    },
                };
            }
            if (
                document === variantAvailabilityPreviewDocument &&
                variables.input.selections[0].storeId === 'eu'
            ) {
                return {
                    previewBuyerPrices: [
                        preview('fr', { status: 'PRICED' }),
                        {
                            marketId: 'fr',
                            salesChannelId: 'app',
                            current: {
                                status: 'UNAVAILABLE',
                                reason: 'NOT_IN_SALES_CHANNEL',
                            },
                        },
                    ],
                };
            }
            return answer(document, variables);
        });
        await render();
        await waitFor(() => expect(row('availability-row-europe-france-web')).toBeTruthy());
        expect(row('availability-row-europe-france-web').dataset.outcome).toBe('purchasable');
        expect(row('availability-row-europe-france-app').dataset.outcome).toBe('NOT_IN_SALES_CHANNEL');
    });

    it('gives the row of a Store without a Market a test id no Market can take', async () => {
        const answer = query.getMockImplementation()!;
        query.mockImplementation(async (document: unknown, variables: Record<string, any>) =>
            document === variantAvailabilityStoreDocument && variables.id === 'eu'
                ? { store: { ...(details.eu as object), markets: { totalItems: 0, items: [] } } }
                : answer(document, variables),
        );
        await render();
        await waitFor(() => expect(row('availability-no-market-europe').dataset.outcome).toBe('no-market'));
    });

    it('previews at most 50 Market and sales channel pairs of a Store, and says how many Markets it checked', async () => {
        const answer = query.getMockImplementation()!;
        const codes = ['a', 'b', 'c', 'd', 'e', 'f'];
        query.mockImplementation(async (document: unknown, variables: Record<string, any>) => {
            if (document === variantAvailabilityStoreDocument && variables.id === 'eu') {
                return {
                    store: {
                        id: 'eu',
                        markets: { totalItems: 6, items: codes.map(code => market(code, code, 'EUR')) },
                        salesChannels: {
                            totalItems: 10,
                            items: Array.from({ length: 10 }, (_, i) => ({
                                id: `c${i}`,
                                code: `c${i}`,
                                isDefault: i === 0,
                                allowedMarkets: codes.map(code => ({ id: code, code })),
                            })),
                        },
                    },
                };
            }
            if (
                document === variantAvailabilityPreviewDocument &&
                variables.input.selections[0].storeId === 'eu'
            ) {
                return { previewBuyerPrices: [] };
            }
            return answer(document, variables);
        });
        listings = [{ status: 'LISTED', store: { id: 'eu', code: 'europe' } }];
        await render();
        await waitFor(() => expect(row('availability-more-europe')).toBeTruthy());
        const requests = calls(variantAvailabilityPreviewDocument);
        expect(requests).toHaveLength(5);
        expect(requests.flatMap(([, variables]) => variables.input.selections)).toHaveLength(50);
        expect(row('availability-more-europe').textContent).toBe(
            'Checked 5 of 6 Markets. Open the Store to see the rest.',
        );
        expect(screen.queryByTestId('availability-row-europe-f')).toBeNull();
    });

    it('names the Stores without the variant in one row, and checks none of them', async () => {
        await render();
        await waitFor(() => expect(row('availability-not-listed')).toBeTruthy());
        expect(row('availability-not-listed').textContent).toContain('americas, asia');
        expect(link('availability-not-listed', 'List it under Availability').getAttribute('href')).toBe(
            '/product-variants/v1#variant-stores',
        );
        const checked = calls(variantAvailabilityStoreDocument).map(([, variables]) => variables.id);
        expect(checked).not.toContain('us');
        expect(checked).not.toContain('ap');
    });

    it('shows a refused Store as an access problem, and the other Stores still', async () => {
        await render();
        await waitFor(() => expect(screen.getByTestId('availability-forbidden-nordics')).toBeTruthy());
        expect(screen.queryByTestId('availability-row-nordics-sweden')).toBeNull();
        expect(row('availability-row-europe-france')).toBeTruthy();
        expect(
            calls(variantAvailabilityPreviewDocument).filter(
                ([, variables]) => variables.input.selections[0].storeId === 'no',
            ),
        ).toHaveLength(1);
    });

    it('checks 6 Stores at first, and another when the merchant asks for it', async () => {
        listings = Array.from({ length: 8 }, (_, i) => ({
            status: 'LISTED',
            store: { id: `s${i}`, code: `store-${i}` },
        }));
        await render();
        await waitFor(() => expect(row('availability-row-store-5-sweden')).toBeTruthy());
        expect(calls(variantAvailabilityStoreDocument)).toHaveLength(6);
        expect(calls(variantAvailabilityPreviewDocument)).toHaveLength(6);
        expect(screen.queryByTestId('availability-store-store-6')).toBeNull();

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Show all 8 Stores' }));
        });
        expect(row('availability-unchecked-store-6')).toBeTruthy();
        expect(row('availability-unchecked-store-7')).toBeTruthy();

        await act(async () => {
            fireEvent.click(
                within(row('availability-unchecked-store-7')).getByRole('button', { name: 'Check store-7' }),
            );
        });
        await waitFor(() => expect(row('availability-row-store-7-sweden')).toBeTruthy());
        expect(calls(variantAvailabilityStoreDocument).map(([, variables]) => variables.id)).toEqual([
            's0',
            's1',
            's2',
            's3',
            's4',
            's5',
            's7',
        ]);
        expect(row('availability-unchecked-store-6')).toBeTruthy();
    });

    it('checks the Stores the page names first before the others', async () => {
        listings = Array.from({ length: 8 }, (_, i) => ({
            status: 'LISTED',
            store: { id: `s${i}`, code: `store-${i}` },
        }));
        await render({ firstStoreIds: ['s7', 's6'] });
        await waitFor(() => expect(row('availability-row-store-7-sweden')).toBeTruthy());
        expect(screen.getAllByTestId(/^availability-store-/).map(heading => heading.textContent)).toEqual([
            'store-7',
            'store-6',
            'store-0',
            'store-1',
            'store-2',
            'store-3',
        ]);
    });

    it('checks no Store until the page knows the first ones, and then no other', async () => {
        listings = Array.from({ length: 8 }, (_, i) => ({
            status: 'LISTED',
            store: { id: `s${i}`, code: `store-${i}` },
        }));
        await render({ firstStoreIds: null });
        await waitFor(() => expect(calls(variantAvailabilityStoresDocument)).toHaveLength(1));
        expect(calls(variantAvailabilityStoreDocument)).toHaveLength(0);

        await render({ firstStoreIds: ['s7', 's6'] });
        await waitFor(() => expect(row('availability-row-store-7-sweden')).toBeTruthy());
        expect(calls(variantAvailabilityStoreDocument).map(([, variables]) => variables.id)).toEqual([
            's7',
            's6',
            's0',
            's1',
            's2',
            's3',
        ]);
    });

    it('asks for the chosen customer and quantity', async () => {
        listings = [{ status: 'LISTED', store: { id: 'eu', code: 'europe' } }];
        await render({ buyer: { customerId: 'c1', quantity: 10 } });
        await waitFor(() => expect(row('availability-row-europe-france')).toBeTruthy());
        const [[, variables]] = calls(variantAvailabilityPreviewDocument);
        expect(variables.input.selections[0]).toMatchObject({ buyer: { customerId: 'c1' }, quantity: 10 });
    });

    it('does not name the Store of a shop with one Store', async () => {
        listings = [{ status: 'LISTED', store: { id: 'eu', code: 'europe' } }];
        await render();
        await waitFor(() => expect(row('availability-row-europe-france')).toBeTruthy());
        expect(screen.queryByTestId('availability-store-europe')).toBeNull();
    });

    it('reads in the Store of a Store scope, not in the global scope', async () => {
        role.scope = 'STORE';
        listings = [{ status: 'LISTED', store: { id: 'eu', code: 'europe' } }];
        await render();
        await waitFor(() => expect(row('availability-row-europe-france')).toBeTruthy());
        for (const [, , headers] of query.mock.calls) {
            expect(headers).not.toEqual({ global: '1' });
        }
    });

    it('asks nothing of the server when the role cannot run the check', async () => {
        role.permissions = false;
        await render({ purchasable: { isPurchasable: true } });
        expect(screen.getByText('Your role cannot check where this variant sells.')).toBeTruthy();
        expect(query).not.toHaveBeenCalled();
    });

    // A role that can read the variant still sees whether it sells in the active Store
    it('shows the answer for the active Store when the role cannot run the check', async () => {
        Object.assign(role, { permissions: false, scope: 'STORE' });
        await render({ purchasable: { isPurchasable: false, reason: 'PRICE_MISSING' } });
        expect(screen.getByTestId('purchasable-status').dataset.reason).toBe('PRICE_MISSING');
        expect(
            screen.getByText(
                'The check needs permission to read Stores, Markets, Sales Channels and price lists.',
            ),
        ).toBeTruthy();
        expect(screen.queryByText('Your role cannot check where this variant sells.')).toBeNull();
        expect(query).not.toHaveBeenCalled();
    });

    // The Seller scope is the cause, not the role
    it('says that a Seller sees no Stores, and asks nothing of the server', async () => {
        Object.assign(role, { scope: 'SELLER', hasStores: false });
        await render();
        expect(screen.getByText("A Seller can't see where this variant sells.")).toBeTruthy();
        expect(screen.queryByText('Your role cannot check where this variant sells.')).toBeNull();
        expect(screen.queryByTestId('pick-a-store-prompt')).toBeNull();
        expect(query).not.toHaveBeenCalled();
    });

    it('offers the Stores of an administrator of a Seller and a Store', async () => {
        role.scope = 'SELLER';
        await render();
        expect(screen.getByTestId('pick-a-store-prompt')).toBeTruthy();
    });

    // An answer the server did not give blames no cause
    it('says which unknown answers come from the price calculation', async () => {
        const answer = query.getMockImplementation()!;
        query.mockImplementation(async (document: unknown, variables: Record<string, any>) => {
            if (
                document !== variantAvailabilityPreviewDocument ||
                variables.input.selections[0].storeId !== 'eu'
            ) {
                return answer(document, variables);
            }
            return {
                previewBuyerPrices: [
                    preview('fr', { status: 'UNKNOWN' }),
                    preview('ch', { status: 'UNAVAILABLE' }),
                ],
            };
        });
        await render();
        await waitFor(() => expect(row('availability-row-europe-france')).toBeTruthy());
        expect(row('availability-row-europe-france').textContent).toContain(
            'The configured price calculation could not be checked.',
        );
        expect(row('availability-row-europe-switzerland').textContent).toContain(
            'The check returned no clear answer for this Market.',
        );
        expect(row('availability-row-europe-austria').textContent).toContain(
            'The check returned no clear answer for this Market.',
        );
    });

    it('keeps the answers on screen while it checks the same variant again', async () => {
        await render();
        await waitFor(() => expect(row('availability-row-europe-france')).toBeTruthy());
        const answer = new Promise(() => {});
        query.mockImplementation(() => answer);
        await render({ revision: 1 });
        await waitFor(() => expect(calls(variantAvailabilityStoreDocument).length).toBe(4));
        expect(row('availability-row-europe-france').dataset.outcome).toBe('purchasable');
        await act(() => new Promise(resolve => setTimeout(resolve, 20)));
        expect(calls(variantAvailabilityStoreDocument)).toHaveLength(4);
    });

    // A check that was running when the save landed may have read the variant before it
    it('checks a Store again when a save lands while its check is still running', async () => {
        const answer = query.getMockImplementation()!;
        let answerFromBeforeTheSave: (value: unknown) => void = () => {};
        let previews = 0;
        query.mockImplementation((document: unknown, variables: Record<string, any>) => {
            if (
                document !== variantAvailabilityPreviewDocument ||
                variables.input.selections[0].storeId !== 'eu'
            ) {
                return answer(document, variables);
            }
            previews++;
            if (previews === 1) {
                return new Promise(resolve => {
                    answerFromBeforeTheSave = resolve;
                });
            }
            return Promise.resolve({
                previewBuyerPrices: [preview('fr', { status: 'UNAVAILABLE', reason: 'NOT_IN_MARKET' })],
            });
        });
        await render();
        await waitFor(() => expect(previews).toBe(1));
        await render({ revision: 1 });
        await waitFor(() =>
            expect(row('availability-row-europe-france').dataset.outcome).toBe('NOT_IN_MARKET'),
        );
        await act(async () => {
            answerFromBeforeTheSave({
                previewBuyerPrices: [preview('fr', { status: 'PRICED' })],
            });
        });
        expect(previews).toBe(2);
        expect(row('availability-row-europe-france').dataset.outcome).toBe('NOT_IN_MARKET');
    });

    // A sales channel past the loaded page may sell into the Market
    it('does not claim that no sales channel sells into a Market when it loaded only some', async () => {
        const answer = query.getMockImplementation()!;
        query.mockImplementation((document: unknown, variables: Record<string, any>) => {
            if (document === variantAvailabilityStoreDocument && variables.id === 'eu') {
                const eu = details.eu as { salesChannels: Record<string, unknown> };
                return Promise.resolve({
                    store: { ...eu, salesChannels: { ...eu.salesChannels, totalItems: 60 } },
                });
            }
            return answer(document, variables);
        });
        await render();
        await waitFor(() => expect(row('availability-row-europe-uk')).toBeTruthy());
        expect(row('availability-row-europe-uk').dataset.outcome).toBe('unknown');
        expect(row('availability-row-europe-uk').textContent).not.toContain('No Sales Channel');
        expect(link('availability-row-europe-uk', 'Open the Store').getAttribute('href')).toBe(
            '/stores/eu?variantId=v1',
        );
        expect(row('availability-more-europe').textContent).toBe(
            'Checked 1 of 60 Sales Channels. Open the Store to see the rest.',
        );
    });

    it('shows no answer of another variant while it checks a new one', async () => {
        await render();
        await waitFor(() => expect(row('availability-row-europe-france')).toBeTruthy());
        const answer = new Promise(() => {});
        query.mockImplementation(() => answer);
        await render({ variantId: 'v2' });
        await waitFor(() => expect(calls(variantAvailabilityStoresDocument).length).toBe(2));
        expect(screen.queryByTestId('availability-row-europe-france')).toBeNull();
        // Nor the Stores of the other variant, which the app would keep as a placeholder.
        expect(screen.queryByTestId('availability-store-europe')).toBeNull();
        expect(screen.queryByTestId('availability-not-listed')).toBeNull();
    });

    it('says when the page holds changes the answers do not include', async () => {
        await render({ unsaved: true });
        await waitFor(() => expect(row('availability-row-europe-france')).toBeTruthy());
        expect(
            screen.getByText('This shows the saved variant. Save your changes to check them.'),
        ).toBeTruthy();
    });
});
