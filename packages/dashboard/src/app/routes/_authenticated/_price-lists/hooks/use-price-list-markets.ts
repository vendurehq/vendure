import { api } from '@/vdb/graphql/api.js';
import { useQuery } from '@tanstack/react-query';

import { priceListMarketsDocument } from '../price-lists.graphql.js';
import { PriceListOwner } from '../utils/price-list-input.js';

/** Placeholder: Markets beyond the first 100 can't be picked. */
const MARKET_PAGE_SIZE = 100;

/**
 * The Markets a list of the owner can name: those of a Store owner, those of the Stores a Seller
 * owner sells in (where it has approved Listings), and the Markets the context reads for a global
 * owner. A list which names none applies in every Market of its currency. `currencyMarkets` are
 * the Markets whose currencies the list can have: those the context reads, or a Store owner's.
 */
export function usePriceListMarkets(owner: PriceListOwner | undefined | null) {
    const storeId = owner?.kind === 'STORE' ? (owner.storeId ?? undefined) : undefined;
    const isSeller = owner?.kind === 'SELLER';
    const sellerId = isSeller ? (owner.sellerId ?? undefined) : undefined;
    const { data, isLoading } = useQuery({
        queryKey: ['priceListMarkets', storeId ?? null],
        queryFn: () => api.query(priceListMarketsDocument, { storeId, options: { take: MARKET_PAGE_SIZE } }),
    });
    const { data: sellerData, isLoading: isSellerLoading } = useQuery({
        queryKey: ['priceListSellerMarkets', sellerId ?? null],
        queryFn: () => api.query(priceListMarketsDocument, { sellerId, options: { take: MARKET_PAGE_SIZE } }),
        enabled: sellerId != null,
    });
    const markets = data?.markets.items ?? [];
    if (isSeller) {
        return {
            markets: sellerData?.markets.items ?? [],
            currencyMarkets: markets,
            isLoading: isLoading || (sellerId != null && isSellerLoading),
        };
    }
    return { markets, currencyMarkets: markets, isLoading };
}
