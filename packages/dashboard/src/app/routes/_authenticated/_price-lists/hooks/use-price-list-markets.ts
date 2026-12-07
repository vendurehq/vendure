import { api } from '@/vdb/graphql/api.js';
import { useQuery } from '@tanstack/react-query';

import { priceListMarketsDocument } from '../price-lists.graphql.js';
import { PriceListOwner } from '../utils/price-list-input.js';

/** Placeholder: Markets beyond the first 100 can't be picked. */
const MARKET_PAGE_SIZE = 100;

/**
 * The Markets a list of the owner can name: those of a Store owner, none for a Seller owner, and
 * the Markets the context reads for a global owner. A list which names none applies in every
 * Market of its currency. `currencyMarkets` are the Markets whose currencies the list can have.
 */
export function usePriceListMarkets(owner: PriceListOwner | undefined | null) {
    const storeId = owner?.kind === 'STORE' ? (owner.storeId ?? undefined) : undefined;
    const { data, isLoading } = useQuery({
        queryKey: ['priceListMarkets', storeId ?? null],
        queryFn: () => api.query(priceListMarketsDocument, { storeId, options: { take: MARKET_PAGE_SIZE } }),
    });
    const markets = data?.markets.items ?? [];
    // TODO(v4-channels P10-6): a Seller's list may name the Markets of the Stores it sells in (its approved Listings), which the Admin API doesn't list yet, so a Seller's list names none.
    const isSeller = owner?.kind === 'SELLER';
    return { markets: isSeller ? [] : markets, currencyMarkets: markets, isLoading };
}
