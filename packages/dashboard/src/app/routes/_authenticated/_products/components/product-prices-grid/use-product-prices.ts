import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { useQuery } from '@tanstack/react-query';

import {
    buildMarketPrices,
    MarketInfo,
    MarketPrice,
    PriceListInfo,
    StoreInfo,
    usePriceCatalog,
} from '../../../_product-variants/components/variant-prices/use-variant-prices.js';
import { productPriceEntriesDocument } from '../../../_product-variants/components/variant-prices/variant-prices.graphql.js';

/** A column of the grid: one base list, with every Market whose base price it holds. */
export interface PriceColumn {
    list: PriceListInfo;
    store: StoreInfo;
    markets: MarketInfo[];
}

/**
 * The base prices of every variant of a Product in every Market, for the price grid. Markets which
 * share a base list share a column, since one value is the price in all of them.
 */
export function useProductPrices(productId: string, enabled: boolean) {
    const catalog = usePriceCatalog();
    const product = useQuery({
        queryKey: ['productPriceEntries', productId],
        queryFn: () => api.query(productPriceEntriesDocument, { id: productId }, WITHOUT_SCOPE_HEADERS),
        enabled,
        placeholderData: undefined,
    });
    const productIsGlobal = product.data?.product?.owner?.kind !== 'STORE';
    const variants = (product.data?.product?.variants ?? []).map(variant => ({
        id: variant.id,
        name: variant.name,
        sku: variant.sku,
        entries: variant.priceListEntries.items,
        markets: buildMarketPrices(catalog.data, variant.priceListEntries.items, productIsGlobal),
    }));
    const columns: PriceColumn[] = [];
    for (const row of buildMarketPrices(catalog.data, [], productIsGlobal)) {
        if (!row.baseList) {
            continue;
        }
        const column = columns.find(c => c.list.id === row.baseList?.id);
        if (column) {
            column.markets.push(row.market);
        } else {
            columns.push({ list: row.baseList, store: row.store, markets: [row.market] });
        }
    }
    return {
        columns,
        variants,
        isLoading: catalog.isLoading || product.isLoading,
        error: catalog.error ?? product.error,
    };
}

/** The base price of a variant in a column's first Market, as the variant page shows it. */
export function marketPriceFor(markets: MarketPrice[], column: PriceColumn) {
    return markets.find(row => row.market.id === column.markets[0]?.id);
}
