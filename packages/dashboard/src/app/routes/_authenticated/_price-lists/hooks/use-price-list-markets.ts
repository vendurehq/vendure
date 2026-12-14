import { api } from '@/vdb/graphql/api.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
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
 *
 * A Seller scope reads only the Markets of its own Seller, whatever the owner, so those are its
 * `markets` and `currencyMarkets`.
 */
export function usePriceListMarkets(owner: PriceListOwner | undefined | null) {
    const { scope } = useScope();
    const scopeSellerId = scope?.kind === 'SELLER' ? scope.sellerId : undefined;
    const storeId = owner?.kind === 'STORE' ? (owner.storeId ?? undefined) : undefined;
    const sellerId = owner?.kind === 'SELLER' ? (owner.sellerId ?? undefined) : scopeSellerId;
    const { data, isLoading } = useQuery({
        queryKey: ['priceListMarkets', storeId ?? null],
        queryFn: () => api.query(priceListMarketsDocument, { storeId, options: { take: MARKET_PAGE_SIZE } }),
        enabled: scopeSellerId == null,
    });
    const { data: sellerData, isLoading: isSellerLoading } = useQuery({
        queryKey: ['priceListSellerMarkets', sellerId ?? null],
        queryFn: () => api.query(priceListMarketsDocument, { sellerId, options: { take: MARKET_PAGE_SIZE } }),
        enabled: sellerId != null,
    });
    const markets = data?.markets.items ?? [];
    const sellerMarkets = sellerData?.markets.items ?? [];
    if (scopeSellerId != null) {
        return { markets: sellerMarkets, currencyMarkets: sellerMarkets, isLoading: isSellerLoading };
    }
    if (owner?.kind === 'SELLER') {
        return {
            markets: sellerMarkets,
            currencyMarkets: markets,
            isLoading: isLoading || (sellerId != null && isSellerLoading),
        };
    }
    return { markets, currencyMarkets: markets, isLoading };
}
