import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { fireEvent, screen, waitFor, within } from '@testing-library/dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VariantStores, type VariantStoresProps } from './variant-stores.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Row {
    code: string;
    status?: 'LISTED' | 'PAUSED' | 'NOT_LISTED';
    /** The outcome of the check in each Market. */
    markets?: Array<'purchasable' | 'OUT_OF_STOCK' | 'NOT_IN_MARKET'>;
    /** The check is still running. */
    checking?: boolean;
    seller?: 'PENDING' | 'LISTED' | 'PAUSED';
}

const { state, setStoreStatus, setSellerListingStatus, setSearchTerm } = vi.hoisted(() => ({
    state: { rows: [] as Row[], searchTerm: '', canUpdate: true },
    setStoreStatus: vi.fn(),
    setSellerListingStatus: vi.fn(),
    setSearchTerm: vi.fn(),
}));
vi.mock('@/vdb/hooks/use-store-listings.js', () => ({
    useProductVariantStoreListings: () => ({
        items: state.rows
            .filter(({ code }) => code.includes(state.searchTerm))
            .map(({ code, status = 'LISTED', seller }) => ({
                storeId: code,
                storeCode: code,
                productVariantId: 'v1',
                status,
                implicit: false,
                sellerListings: seller
                    ? [
                          {
                              id: `${code}-offer`,
                              storeId: code,
                              sellerId: 's',
                              seller: { name: 'Acme' },
                              status: seller,
                          },
                      ]
                    : [],
            })),
        totalItems: state.rows.filter(({ code }) => code.includes(state.searchTerm)).length,
        searchTerm: state.searchTerm,
        setSearchTerm,
        isLoading: false,
        isFetching: false,
        isError: false,
        isMutating: false,
        canUpdateInStore: () => state.canUpdate,
        canUpdateListingInStore: () => state.canUpdate,
        canApproveListingInStore: () => state.canUpdate,
        setStoreStatus,
        setSellerListingStatus,
    }),
}));
vi.mock('@/vdb/hooks/use-store-count.js', () => ({ useStoreCount: () => state.rows.length }));
vi.mock('./use-variant-availability.js', () => ({
    useVariantAvailability: () => ({
        stores: state.rows.flatMap(({ code, markets, checking }) =>
            checking
                ? [{ id: code, code, rows: [], isLoading: true }]
                : markets
                  ? [
                        {
                            id: code,
                            code,
                            store: { markets: { items: markets, totalItems: markets.length } },
                            rows: markets.map((outcome, index) => ({
                                market: {
                                    id: `${code}-${index}`,
                                    code: `${code}-${index}`,
                                    currencyCode: 'EUR',
                                },
                                outcome:
                                    outcome === 'purchasable'
                                        ? { kind: 'purchasable' }
                                        : { kind: 'reason', reason: outcome },
                            })),
                        },
                    ]
                  : [],
        ),
    }),
}));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

describe('VariantStores', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        vi.resetAllMocks();
        // The test DOM has no CSS.escape, which an open menu uses.
        vi.stubGlobal('CSS', { escape: (value: string) => value });
        Object.assign(state, { rows: [], searchTerm: '', canUpdate: true });
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        vi.unstubAllGlobals();
        container.remove();
    });

    async function render(rows: Row[], props: Partial<VariantStoresProps> = {}) {
        state.rows = rows;
        await act(async () => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <VariantStores
                        variantId="v1"
                        isSellerOwned={false}
                        missingByStore={new Map()}
                        firstStoreIds={[]}
                        {...props}
                    />
                </I18nProvider>,
            );
        });
    }

    const row = (code: string) => screen.getByTestId(`store-listing-row-${code}`);
    const shownStores = () =>
        screen
            .getAllByTestId(/^store-listing-row-/)
            .map(element => element.dataset.testid!.replace('store-listing-row-', ''));
    const openMenu = async (code: string) => {
        const trigger = within(row(code)).getByRole('button', { name: `More actions for ${code}` });
        await act(async () => {
            fireEvent.click(trigger);
        });
        return waitFor(() => screen.getAllByRole('menuitem'));
    };

    it('shows the status, the reach and the exceptions of each Store', async () => {
        await render(
            [
                { code: 'alpha', markets: ['purchasable', 'purchasable'] },
                { code: 'beta', markets: ['purchasable', 'NOT_IN_MARKET'] },
                { code: 'gamma', markets: ['OUT_OF_STOCK'] },
                { code: 'delta', status: 'PAUSED' },
                { code: 'epsilon', status: 'NOT_LISTED' },
            ],
            { missingByStore: new Map([['beta', ['CHF']]]) },
        );
        expect(shownStores().map(code => row(code).textContent)).toEqual([
            'alpha2 Markets',
            'betaMissing CHF1 of 2 Markets',
            'gammaOut of stock',
            'deltaPaused',
            'epsilonNot listed',
        ]);
    });

    it('says nothing about the reach of a Store while its check runs', async () => {
        await render([{ code: 'berlin', checking: true }, { code: 'paris' }]);
        expect(row('berlin').textContent).toBe('berlin');
        // This Store has no check, so the row says how it lists the variant
        expect(row('paris').textContent).toBe('parisListed');
    });

    it('changes the listing of a Store from its menu, and opens the preview of the Store', async () => {
        const onShowPreview = vi.fn();
        await render([{ code: 'alpha' }, { code: 'beta', status: 'NOT_LISTED' }], { onShowPreview });
        const items = await openMenu('alpha');
        expect(items.map(item => item.textContent)).toEqual(['Pause', 'Unlist', 'Show buyer preview']);
        await act(async () => {
            fireEvent.click(items[0]);
        });
        expect(setStoreStatus).toHaveBeenCalledWith('alpha', 'PAUSED');

        const [, , preview] = await openMenu('alpha');
        await act(async () => {
            fireEvent.click(preview);
        });
        expect(onShowPreview).toHaveBeenCalledWith('alpha');
    });

    it('has no menu where the role can do nothing', async () => {
        state.canUpdate = false;
        await render([{ code: 'alpha' }, { code: 'beta' }]);
        expect(within(row('alpha')).queryByRole('button')).toBeNull();
    });

    it('offers no listing action for a product of a Seller, only its Seller listings', async () => {
        await render([{ code: 'alpha', status: 'NOT_LISTED', seller: 'PENDING' }, { code: 'beta' }], {
            isSellerOwned: true,
        });
        expect(within(row('alpha')).queryByRole('button')).toBeNull();
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Approve Acme in alpha' }));
        });
        expect(setSellerListingStatus).toHaveBeenCalledWith('alpha-offer', 'LISTED');
    });

    it('shows the first Stores of many, and the others on request or in a search', async () => {
        const rows = Array.from({ length: 8 }, (_, index) => ({ code: `store-${index}` }));
        const firstStoreIds = ['store-7', 'store-0'];
        await render(rows, { firstStoreIds });
        expect(shownStores()).toEqual(firstStoreIds);

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Show all 8 Stores' }));
        });
        expect(shownStores()).toHaveLength(8);

        const search = screen.getByTestId('store-listings-search');
        await act(async () => {
            fireEvent.input(search, { target: { value: 'store-5' } });
        });
        expect(setSearchTerm).toHaveBeenCalledWith('store-5');
        state.searchTerm = 'store-5';
        await render(rows, { firstStoreIds });
        expect(shownStores()).toEqual(['store-5']);
    });

    it('names no Store in a shop with one, and shows its actions as buttons', async () => {
        await render([{ code: 'alpha', status: 'PAUSED' }], { problems: 'Why it does not sell' });
        expect(row('alpha').textContent).toBe('PausedResumeUnlist');
        expect(container.textContent).toContain('Why it does not sell');
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
        });
        expect(setStoreStatus).toHaveBeenCalledWith('alpha', 'LISTED');
    });
});
