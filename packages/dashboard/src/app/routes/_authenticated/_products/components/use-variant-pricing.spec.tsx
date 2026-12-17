import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getOperationAST } from 'graphql';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { uiConfig } from 'virtual:vendure-ui-config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useVariantPricing } from './use-variant-pricing.js';

const { useScope, useAuth, query, mutate } = vi.hoisted(() => ({
    useScope: vi.fn(),
    useAuth: vi.fn(),
    query: vi.fn(),
    mutate: vi.fn(),
}));
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope }));
vi.mock('@/vdb/hooks/use-auth.js', () => ({ useAuth }));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query, mutate }, WITHOUT_SCOPE_HEADERS: { global: '1' } }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const permissions = ['ReadCatalog', 'UpdateCatalog', 'CreateCatalog', 'UpdateStockLocation'];
const globalOwner = { kind: 'GLOBAL' };
const store = { kind: 'STORE', storeId: '2' };
const seller = { kind: 'SELLER', sellerId: '4' };
const globalScope = { scope: globalOwner, isGlobal: true };
function sellerLists(currencies: string[], totalItems = currencies.length) {
    return {
        priceLists: {
            items: currencies.map((currencyCode, id) => ({ id, owner: seller, currencyCode })),
            totalItems,
        },
    };
}

// Runs real Query observers with the Dashboard's keepPreviousData default.
describe('useVariantPricing', () => {
    let root: ReturnType<typeof createRoot>;
    let client: QueryClient;
    let pricing: ReturnType<typeof useVariantPricing>;
    let owner: object | null;
    let activeScope: object;
    const currencies = vi.fn();
    const priceLists = vi.fn();
    const locations = vi.fn();

    function Probe({ id }: { id: string }) {
        pricing = useVariantPricing(id);
        return null;
    }
    const flush = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 5)));
    async function render(id = '1') {
        await act(async () =>
            root.render(
                <QueryClientProvider client={client}>
                    <Probe id={id} />
                </QueryClientProvider>,
            ),
        );
        await flush();
        await flush();
    }

    beforeEach(() => {
        root = createRoot(document.createElement('div'));
        client = new QueryClient({ defaultOptions: { queries: { placeholderData: keepPreviousData } } });
        owner = globalOwner;
        activeScope = { isGlobal: true };
        useScope.mockReturnValue(globalScope);
        useAuth.mockReturnValue({ user: { id: '1' }, scopes: { global: permissions, stores: [] } });
        currencies.mockReset().mockResolvedValue({ marketCurrencyCodes: ['EUR', 'USD'] });
        priceLists.mockReset().mockResolvedValue(sellerLists(['USD']));
        locations.mockReset().mockResolvedValue({ stockLocations: { totalItems: 1, items: [{ id: '5' }] } });
        mutate.mockReset().mockResolvedValue({});
        query.mockReset().mockImplementation((document, variables, headers) => {
            switch (getOperationAST(document)?.name?.value) {
                case 'VariantOwner':
                    return Promise.resolve({
                        product: owner && { id: variables.productId, owner },
                        activeScope,
                    });
                case 'VariantMarketCurrencies':
                    return currencies(variables, headers);
                case 'VariantSellerCurrencies':
                    return priceLists(variables.options, headers);
                case 'VariantStockLocations':
                    return locations(variables.options, headers);
                default:
                    throw new Error('Unexpected request');
            }
        });
    });
    afterEach(() => {
        act(() => root.unmount());
        client.clear();
    });

    it('does not request prices before the scope or permissions load', async () => {
        useScope.mockReturnValue({ isLoading: true });
        await render();
        expect(pricing).toMatchObject({ loading: true, canCreate: false });
        useScope.mockReturnValue(globalScope);
        useAuth.mockReturnValue({});
        await render();
        expect(pricing.canCreate).toBe(false);
        expect(query).not.toHaveBeenCalled();
    });

    it('offers only current Market currencies globally and in a Store without price-list access', async () => {
        useAuth.mockReturnValue({
            scopes: { global: ['ReadProduct', 'UpdateProduct', 'CreateProduct'], stores: [] },
        });
        activeScope = { isGlobal: true, market: { currencyCode: 'GBP' } };
        await render();
        expect(currencies).toHaveBeenCalledExactlyOnceWith({}, { global: '1' });
        expect(pricing).toMatchObject({
            currencyCodes: ['EUR', 'USD'],
            currencyCode: undefined,
            canCreate: false,
        });
        act(() => pricing.setCurrencyCode('GBP'));
        expect(pricing.canCreate).toBe(false);
        act(() => pricing.setCurrencyCode('USD'));
        expect(pricing).toMatchObject({ canCreate: true, sendsStock: false });
        await pricing.createVariants({ input: [] });
        expect(mutate).toHaveBeenCalledWith(expect.anything(), { input: [] }, { global: '1' });
        expect(locations).not.toHaveBeenCalled();
        currencies.mockResolvedValueOnce({ marketCurrencyCodes: ['EUR'] });
        act(() => pricing.setStore('2'));
        await flush();
        expect(currencies).toHaveBeenLastCalledWith({}, { [uiConfig.api.storeHeaderKey]: '2' });
        expect(pricing).toMatchObject({ currencyCodes: ['EUR'], currencyCode: 'EUR', canCreate: true });
        expect(priceLists).not.toHaveBeenCalled();
    });

    it('reads every page of the Seller’s own base lists without using Store currencies', async () => {
        owner = seller;
        priceLists.mockResolvedValueOnce(sellerLists(Array(100).fill('USD'), 103)).mockResolvedValueOnce({
            priceLists: {
                totalItems: 103,
                items: [
                    { currencyCode: 'EUR', owner: seller },
                    { currencyCode: 'GBP', owner: store },
                    { currencyCode: 'CHF', owner: { kind: 'SELLER', sellerId: '5' } },
                ],
            },
        });
        await render();
        expect(currencies).not.toHaveBeenCalled();
        expect(priceLists).toHaveBeenCalledTimes(2);
        expect(priceLists).toHaveBeenLastCalledWith(
            expect.objectContaining({ skip: 100, filter: { isBase: { eq: true } } }),
            { [uiConfig.api.sellerHeaderKey]: '4' },
        );
        expect(pricing).toMatchObject({ currencyCodes: ['EUR', 'USD'], canCreate: false });
    });

    // Seller currencies come back in list order; the picker shows them alphabetically.
    it('lists Seller currencies in alphabetical order without duplicates', async () => {
        owner = seller;
        priceLists.mockResolvedValueOnce(sellerLists(['USD', 'CHF', 'USD', 'EUR', 'AUD']));
        await render();
        expect(pricing).toMatchObject({
            currencyCodes: ['AUD', 'CHF', 'EUR', 'USD'],
            currencyCode: undefined,
        });
    });

    it('fails closed on an incomplete Seller page and when Seller list access is revoked', async () => {
        owner = seller;
        priceLists.mockResolvedValueOnce(sellerLists([], 5));
        await render();
        expect(pricing).toMatchObject({ canCreate: false, currencyCode: undefined });
        act(() => pricing.retry?.());
        await flush();
        expect(pricing.canCreate).toBe(true);
        useAuth.mockReturnValue({
            user: { id: '1' },
            scopes: { global: ['ReadProduct', 'UpdateProduct', 'CreateProduct'], stores: [] },
        });
        await render();
        expect(pricing).toMatchObject({ denied: true, canCreate: false, currencyCodes: [] });
        expect(priceLists).toHaveBeenCalledTimes(2);
        expect(currencies).not.toHaveBeenCalled();
    });

    it('requires a new choice if the selected currency disappears during a refresh', async () => {
        await render();
        act(() => pricing.setCurrencyCode('USD'));
        currencies.mockResolvedValue({ marketCurrencyCodes: ['EUR'] });
        await act(async () => {
            await client.invalidateQueries({ queryKey: ['variantPriceCurrencies'] });
        });
        await flush();
        expect(pricing).toMatchObject({ currencyCodes: ['EUR'], currencyCode: undefined, canCreate: false });
        act(() => pricing.setCurrencyCode('EUR'));
        expect(pricing.canCreate).toBe(true);
    });

    it('uses the single currency and sole stock location of a one-Store installation', async () => {
        activeScope = { isGlobal: true, store: { id: '2' }, market: { currencyCode: 'USD' } };
        currencies.mockResolvedValue({ marketCurrencyCodes: ['USD'] });
        await render();
        expect(pricing).toMatchObject({
            picksTarget: false,
            currencyCode: 'USD',
            canCreate: true,
            stockLocation: { id: '5' },
        });
        expect(locations).toHaveBeenCalledWith(
            expect.objectContaining({ filter: { ownerStoreId: { eq: '2' } } }),
            { global: '1' },
        );
    });

    it('does not use a previous Store or an out-of-order response after a target change', async () => {
        await render();
        act(() => pricing.setCurrencyCode('EUR'));
        act(() => pricing.setStore());
        expect(pricing).toMatchObject({ needsStore: true, canCreate: false, currencyCode: undefined });
        const delayed = Promise.withResolvers<{ marketCurrencyCodes: string[] }>();
        currencies.mockReturnValueOnce(delayed.promise);
        act(() => pricing.setStore('1'));
        await flush();
        expect(pricing).toMatchObject({ loading: true, canCreate: false, currencyCode: undefined });
        currencies.mockResolvedValue({ marketCurrencyCodes: ['USD'] });
        act(() => pricing.setStore('2'));
        await flush();
        delayed.resolve({ marketCurrencyCodes: ['EUR'] });
        await flush();
        expect(pricing).toMatchObject({ currencyCode: 'USD', canCreate: true });
        await pricing.createVariants({ input: [] });
        expect(mutate).toHaveBeenCalledWith(
            expect.anything(),
            { input: [] },
            { [uiConfig.api.storeHeaderKey]: '2' },
        );
        act(() => pricing.setShared());
        await flush();
        expect(pricing.sendsStock).toBe(false);
    });

    it.each([store, seller])('keeps the $kind owner even in All Stores', async target => {
        owner = target;
        currencies.mockResolvedValue({ marketCurrencyCodes: ['USD'] });
        await render();
        expect(pricing).toMatchObject({ target, picksTarget: false, canCreate: true });
        await pricing.createVariants({ input: [] });
        const headers =
            target.kind === 'STORE'
                ? { [uiConfig.api.storeHeaderKey]: '2' }
                : { [uiConfig.api.sellerHeaderKey]: '4' };
        expect(mutate).toHaveBeenCalledWith(expect.anything(), { input: [] }, headers);
        expect(locations).toHaveBeenCalledWith(expect.anything(), headers);
    });

    it('preselects the sidebar Market currency in its Store and keeps the Market', async () => {
        const vienna = { kind: 'STORE', storeId: '2', marketCode: 'at' };
        const sidebar = { store: { id: '2', defaultMarket: { currencyCode: 'EUR' } }, isGlobal: false };
        owner = store;
        currencies.mockResolvedValue({ marketCurrencyCodes: ['CHF', 'EUR', 'USD'] });
        useScope.mockReturnValue({ ...sidebar, scope: vienna, market: { currencyCode: 'USD' } });
        await render();
        expect(pricing).toMatchObject({ target: vienna, currencyCode: 'USD', canCreate: true });
        await pricing.createVariants({ input: [] });
        expect(mutate).toHaveBeenCalledWith(
            expect.anything(),
            { input: [] },
            { [uiConfig.api.storeHeaderKey]: '2', [uiConfig.api.marketCodeKey]: 'at' },
        );
        act(() => pricing.setCurrencyCode('CHF'));
        expect(pricing.currencyCode).toBe('CHF');

        // Without a Market in the sidebar, the Store's default Market currency is preselected.
        useScope.mockReturnValue({ ...sidebar, scope: store });
        await render();
        expect(pricing).toMatchObject({ target: store, currencyCode: 'EUR', canCreate: true });

        // Another Store's prices get no preselection from the sidebar Market.
        useScope.mockReturnValue({ ...sidebar, scope: { kind: 'STORE', storeId: '3' } });
        await render();
        expect(pricing).toMatchObject({ target: store, currencyCode: undefined, canCreate: false });
    });

    it('leaves stock in several locations to the server and writes none without a location', async () => {
        owner = store;
        locations.mockResolvedValue({ stockLocations: { totalItems: 2, items: [{ id: '5' }] } });
        currencies.mockResolvedValue({ marketCurrencyCodes: ['EUR'] });
        await render();
        expect(pricing).toMatchObject({ canCreate: true, sendsStock: true, stockLocation: undefined });
        locations.mockResolvedValue({ stockLocations: { totalItems: 0, items: [] } });
        await render('2');
        expect(pricing).toMatchObject({ canCreate: true, sendsStock: false });
        expect(locations).toHaveBeenCalledTimes(2);
    });

    it('does not write stock after stock access is lost', async () => {
        owner = store;
        currencies.mockResolvedValue({ marketCurrencyCodes: ['EUR'] });
        await render();
        expect(pricing.sendsStock).toBe(true);
        useAuth.mockReturnValue({ scopes: { global: permissions.slice(0, 3), stores: [] } });
        await render();
        expect(pricing.sendsStock).toBe(false);
        expect(locations).toHaveBeenCalledTimes(1);
    });

    it('checks stock permissions at the selected Store even when the sidebar stays global', async () => {
        useAuth.mockReturnValue({
            scopes: {
                global: ['ReadCatalog', 'UpdateProduct', 'CreateProduct'],
                stores: [{ storeId: '2', permissions: ['UpdateStockLocation'] }],
            },
        });
        await render();
        act(() => pricing.setStore('2'));
        await flush();
        expect(pricing.sendsStock).toBe(true);
        act(() => pricing.setStore('1'));
        await flush();
        expect(pricing.sendsStock).toBe(false);
        expect(locations).toHaveBeenCalledTimes(1);
    });

    it('does not promote a Store operator to a global editor or keep a revoked choice', async () => {
        await render();
        act(() => pricing.setCurrencyCode('EUR'));
        expect(pricing.canCreate).toBe(true);
        useScope.mockReturnValue({ scope: store, isGlobal: false });
        useAuth.mockReturnValue({ scopes: { global: [], stores: [{ storeId: '2', permissions }] } });
        await render();
        expect(pricing).toMatchObject({ canCreate: false, denied: true, currencyCode: undefined });
        expect(() => pricing.createVariants({ input: [] })).toThrow();
        expect(mutate).not.toHaveBeenCalled();
    });

    it('reports a product it cannot read as missing, not as denied', async () => {
        owner = null;
        await render();
        expect(pricing).toMatchObject({
            missingProduct: true,
            denied: false,
            loading: false,
            canCreate: false,
        });
        expect(currencies).not.toHaveBeenCalled();
    });

    it('ignores stale Market currencies while loading, on empty results and on error', async () => {
        activeScope = { isGlobal: true, store: { id: '2' }, market: { currencyCode: 'GBP' } };
        currencies.mockResolvedValueOnce({ marketCurrencyCodes: [] });
        await render();
        expect(pricing).toMatchObject({ currencyCode: undefined, canCreate: false, retry: undefined });
        currencies.mockResolvedValueOnce({ marketCurrencyCodes: ['USD'] });
        await act(async () => {
            await client.invalidateQueries({ queryKey: ['variantPriceCurrencies'] });
        });
        await flush();
        expect(pricing.canCreate).toBe(true);
        const pending = Promise.withResolvers<{ marketCurrencyCodes: string[] }>();
        currencies.mockReturnValueOnce(pending.promise);
        await act(async () => {
            void client.invalidateQueries({ queryKey: ['variantPriceCurrencies'] });
        });
        await flush();
        expect(pricing).toMatchObject({
            loading: true,
            canCreate: false,
            currencyCode: undefined,
            currencyCodes: [],
        });
        pending.reject(new Error('Could not read Markets'));
        await flush();
        expect(pricing).toMatchObject({ canCreate: false, currencyCode: undefined, currencyCodes: [] });
        currencies.mockResolvedValueOnce({ marketCurrencyCodes: ['EUR'] });
        act(() => pricing.retry?.());
        await flush();
        expect(pricing).toMatchObject({ currencyCode: 'EUR', canCreate: true });
    });
});
