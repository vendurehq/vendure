import type { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import type { Store } from '../../entity/store/store.entity';

/**
 * @description
 * Resolves the `outOfStockThreshold` of a ProductVariant: the stock level below which it may not
 * be sold. A variant with `useGlobalOutOfStockThreshold` takes it from the Channel, otherwise it
 * uses its own `outOfStockThreshold`.
 *
 * Pass the Channel the request (or Order) belongs to. `GlobalSettings.outOfStockThreshold` is no
 * longer consulted from v4.0. Its value is copied to every Channel by the v4 migration.
 *
 * @docsCategory products & stock
 * @since 4.0.0
 */
export function resolveOutOfStockThreshold(
    variant: Pick<ProductVariant, 'useGlobalOutOfStockThreshold' | 'outOfStockThreshold'>,
    store: Pick<Store, 'outOfStockThreshold'>,
): number {
    return variant.useGlobalOutOfStockThreshold ? store.outOfStockThreshold : variant.outOfStockThreshold;
}
