import type { ResultOf } from '@/vdb/graphql/graphql.js';

import type { lowStockListingsQuery } from './low-stock-widget.graphql.js';

type SellerListing = ResultOf<typeof lowStockListingsQuery>['listings']['items'][number];

/** The variants which a Seller offers, once each, with the stock of the Seller in all its locations. */
export function getSellerVariantStock(listings: SellerListing[]) {
    const byVariant = new Map(
        listings.flatMap(({ productVariant, stockLevels }) => {
            if (!productVariant) {
                return [];
            }
            const levels = stockLevels ?? [];
            return [
                [
                    productVariant.id,
                    {
                        ...productVariant,
                        stockOnHand: levels.reduce((sum, level) => sum + level.stockOnHand, 0),
                        stockAllocated: levels.reduce((sum, level) => sum + level.stockAllocated, 0),
                    },
                ] as const,
            ];
        }),
    );
    return [...byVariant.values()];
}
