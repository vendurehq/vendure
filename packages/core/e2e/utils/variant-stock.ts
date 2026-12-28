import type { SimpleGraphQLClient } from '@vendure/testing';

import type { ResultOf } from '../graphql/graphql-admin';
import { getStockDocument } from '../graphql/shared-definitions';

import { requireItem } from './require-item';

type VariantStock = NonNullable<ResultOf<typeof getStockDocument>['productVariant']>;

/** Reads the stock of a variant: the totals in the client's Store, and the figures of each StockLevel. */
export async function getVariantStock(
    adminClient: SimpleGraphQLClient,
    variantId: string,
): Promise<VariantStock> {
    const { productVariant } = await adminClient.query(getStockDocument, { id: variantId });
    return requireItem(productVariant);
}

/** The StockLevel of the variant at the StockLocation, if it has one. */
export function levelAt(variant: VariantStock, stockLocationId: string) {
    return variant.stockLevels.find(l => l.stockLocationId === stockLocationId);
}
