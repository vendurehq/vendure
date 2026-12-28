import type { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import type { Store } from '../../../entity/store/store.entity';

/**
 * @description
 * Resolves the `outOfStockThreshold` of a ProductVariant: the stock level below which it may not
 * be sold. A variant with `useStoreOutOfStockThreshold` takes it from the Store, otherwise it
 * uses its own `outOfStockThreshold`.
 *
 * Pass the Store the request (or Order) belongs to. `GlobalSettings.outOfStockThreshold` is no
 * longer consulted from v4.0. Its value is copied to every Store by the v4 migration.
 *
 * @docsCategory products & stock
 * @since 4.0.0
 */
export function resolveOutOfStockThreshold(
    variant: Pick<ProductVariant, 'useStoreOutOfStockThreshold' | 'outOfStockThreshold'>,
    store: Pick<Store, 'outOfStockThreshold'>,
): number {
    return variant.useStoreOutOfStockThreshold ? store.outOfStockThreshold : variant.outOfStockThreshold;
}
