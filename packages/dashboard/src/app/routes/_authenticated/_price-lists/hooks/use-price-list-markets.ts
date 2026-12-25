import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { PriceListOwner } from '../../../../common/prices/price-list-input.js';
import { priceListCurrencyCodesDocument, priceListMarketsDocument } from '../price-lists.graphql.js';

/** Placeholder: Markets beyond the first 100 can't be picked. */
const MARKET_PAGE_SIZE = 100;

const sortedCurrencies = (codes: string[]) => Array.from(new Set(codes)).sort((a, b) => a.localeCompare(b));

/**
 * The Markets a list of the owner can name, and the `currencies` it can have. A list which names
 * no Market applies in every Market of its currency.
 *
 * - A Store owner: that Store's Markets and their currencies.
 * - A Seller owner: the Markets of the Stores it sells in (where it has LISTED Listings).
 * - A shared list: the Markets the page's scope reads. A global scope reads none, as the server
 *   lists the Markets of one Store at a time.
 * - A shared or Seller list can have the currencies of the Markets the page's scope reads: every
 *   Store's in a global scope.
 * - In a Seller scope, whatever the owner: its own Seller's Markets and their currencies.
 *
 * The page's scope can differ from the Dashboard's, such as All Stores for a shared new list.
 */
export function usePriceListMarkets(owner: PriceListOwner | undefined | null) {
    const { scope, isGlobal } = useScope();
    const scopedApi = useScopedApi();
    const scopeKey = useLocalScope()?.queryKey;
    const scopeSellerId = scope?.kind === 'SELLER' ? scope.sellerId : undefined;
    const storeId = owner?.kind === 'STORE' ? (owner.storeId ?? undefined) : undefined;
    const sellerId = owner?.kind === 'SELLER' ? (owner.sellerId ?? undefined) : scopeSellerId;
    const usesScopeCurrencies =
        scopeSellerId == null && (owner?.kind === 'GLOBAL' || owner?.kind === 'SELLER');
    const { data, isLoading: marketsLoading } = useQuery({
        queryKey: ['priceListMarkets', storeId ?? null, scopeKey],
        queryFn: () =>
            scopedApi.query(priceListMarketsDocument, { storeId, options: { take: MARKET_PAGE_SIZE } }),
        // A global scope lists the Markets of a given Store only
        enabled: scopeSellerId == null && (storeId != null || !isGlobal),
    });
    const { data: sellerData, isLoading: sellerMarketsLoading } = useQuery({
        queryKey: ['priceListSellerMarkets', sellerId ?? null, scopeKey],
        queryFn: () =>
            scopedApi.query(priceListMarketsDocument, { sellerId, options: { take: MARKET_PAGE_SIZE } }),
        enabled: sellerId != null,
    });
    const { data: currencyData, isLoading: scopeCurrenciesLoading } = useQuery({
        queryKey: ['priceListCurrencyCodes', scopeKey],
        queryFn: () => scopedApi.query(priceListCurrencyCodesDocument, {}),
        enabled: usesScopeCurrencies,
    });
    const markets = data?.markets.items;
    const sellerMarkets = sellerData?.markets.items;
    const scopeCurrencies = currencyData?.marketCurrencyCodes;
    const currencyMarkets = scopeSellerId == null ? markets : sellerMarkets;
    const currencies = useMemo(
        () =>
            sortedCurrencies(
                usesScopeCurrencies
                    ? (scopeCurrencies ?? [])
                    : (currencyMarkets ?? []).map(m => m.currencyCode),
            ),
        [usesScopeCurrencies, scopeCurrencies, currencyMarkets],
    );
    const currencyMarketsLoading = scopeSellerId == null ? marketsLoading : sellerMarketsLoading;
    const currenciesLoading = usesScopeCurrencies ? scopeCurrenciesLoading : currencyMarketsLoading;
    const ownMarkets = scopeSellerId != null || owner?.kind === 'SELLER' ? sellerMarkets : markets;
    return { markets: ownMarkets ?? [], currencies, currenciesLoading };
}
