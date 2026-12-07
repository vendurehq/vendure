import { api } from '@/vdb/graphql/api.js';
import { useQuery } from '@tanstack/react-query';

import { priceListMarketsDocument } from '../price-lists.graphql.js';
import { PriceListOwner } from '../utils/price-list-input.js';

/** Placeholder: Markets beyond the first 100 can't be picked. */
const MARKET_PAGE_SIZE = 100;

/**
 * The Markets a list of the owner can name: those of a Store owner, and the Markets the context
 * reads for any other owner.
 */
export function usePriceListMarkets(owner: PriceListOwner | undefined | null) {
    const storeId = owner?.kind === 'STORE' ? (owner.storeId ?? undefined) : undefined;
    const { data, isLoading } = useQuery({
        queryKey: ['priceListMarkets', storeId ?? null],
        queryFn: () => api.query(priceListMarketsDocument, { storeId, options: { take: MARKET_PAGE_SIZE } }),
    });
    return { markets: data?.markets.items ?? [], isLoading };
}
