import { api } from '@/vdb/graphql/api.js';
import { useQuery } from '@tanstack/react-query';

import { variantPriceListEntriesDocument } from '../price-lists.graphql.js';
import { usePriceListMarkets } from './use-price-list-markets.js';

/** Placeholder: the block shows the first 50 entries. */
const ENTRY_PAGE_SIZE = 50;

/** The query key of a variant's entries, so that saving the variant's prices refreshes them. */
export function variantPriceListEntriesQueryKey(productVariantId: string | undefined) {
    return ['variantPriceListEntries', productVariantId];
}

/**
 * The entries of a ProductVariant in every list the context reads, base lists first, with the
 * codes of the Markets each list names.
 */
export function useVariantPriceLists(productVariantId: string | undefined) {
    const { data, isLoading } = useQuery({
        queryKey: variantPriceListEntriesQueryKey(productVariantId),
        queryFn: () =>
            api.query(variantPriceListEntriesDocument, {
                id: productVariantId!,
                options: { take: ENTRY_PAGE_SIZE },
            }),
        enabled: !!productVariantId,
    });
    const { markets } = usePriceListMarkets(undefined);
    const marketCodes = new Map(markets.map(m => [m.id, m.code]));
    const entries = [...(data?.productVariant?.priceListEntries.items ?? [])].sort(
        (a, b) =>
            Number(b.priceList?.isBase) - Number(a.priceList?.isBase) ||
            (a.priceList?.currencyCode ?? '').localeCompare(b.priceList?.currencyCode ?? '') ||
            a.minQuantity - b.minQuantity,
    );
    return {
        entries: entries.map(entry => ({
            ...entry,
            marketCodes: (entry.priceList?.marketIds ?? []).map(id => marketCodes.get(id) ?? id),
        })),
        totalItems: data?.productVariant?.priceListEntries.totalItems ?? 0,
        isLoading,
    };
}
