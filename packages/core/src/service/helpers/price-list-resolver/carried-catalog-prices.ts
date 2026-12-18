import { ID } from '@vendure/common/lib/shared-types';

import type { PriceListCatalogOffers, PriceListResolutionScope } from './price-list-resolver';

/**
 * The catalog prices which a ProductVariant object carries, by scope: the offers of the shop and of
 * the Sellers, resolved once by the ProductPriceApplicator, then read from the object again. `null`
 * is a variant with no offer in the scope. They are kept in a non-enumerable property, so that a copy of the object which keeps its
 * property descriptors, such as the one the TranslatorService returns, shares them and is priced
 * without a second query. Nothing else sees the property: it is not a column, and neither JSON nor
 * GraphQL reads it.
 */
const CARRIED_CATALOG_PRICES = Symbol('carriedCatalogPrices');

type Carrier = object & { [CARRIED_CATALOG_PRICES]?: Map<string, PriceListCatalogOffers | null> };

/**
 * @description
 * The catalog prices which the variant object carries, keyed by {@link catalogPriceScopeKey}. The
 * map is created on first use, and is the one its translated copies share.
 *
 * @internal
 */
export function carriedCatalogPrices(variant: object): Map<string, PriceListCatalogOffers | null> {
    const carrier = variant as Carrier;
    let carried = carrier[CARRIED_CATALOG_PRICES];
    if (!carried) {
        carried = new Map();
        Object.defineProperty(carrier, CARRIED_CATALOG_PRICES, { value: carried, configurable: true });
    }
    return carried;
}

/**
 * @description
 * Makes `to`, another object of the same variant, carry the catalog prices of `from`.
 *
 * @internal
 */
export function shareCarriedCatalogPrices(from: object, to: object): void {
    const carried = (from as Carrier)[CARRIED_CATALOG_PRICES];
    if (carried && carried !== (to as Carrier)[CARRIED_CATALOG_PRICES]) {
        Object.defineProperty(to, CARRIED_CATALOG_PRICES, { value: carried, configurable: true });
    }
}

/**
 * @description
 * The key of a scope in {@link carriedCatalogPrices}.
 *
 * @internal
 */
export function catalogPriceScopeKey(scope: PriceListResolutionScope): string {
    return `${String(scope.storeId)}:${String(scope.marketId)}:${scope.currencyCode}`;
}

/**
 * @description
 * Whether the variant object carries a catalog price of the shop in the Store, in any Market or
 * currency. Such a price comes from an entry in an enabled list of the Store or in a global list, so
 * the variant has a price in the Store. A Seller's offer doesn't count. `false` means only that the
 * object does not show it.
 *
 * @internal
 */
export function carriesCatalogPriceInStore(variant: object, storeId: ID): boolean {
    const carried = (variant as Carrier)[CARRIED_CATALOG_PRICES];
    if (!carried) {
        return false;
    }
    const prefix = `${String(storeId)}:`;
    for (const [key, offers] of carried) {
        if (offers?.shop && key.startsWith(prefix)) {
            return true;
        }
    }
    return false;
}
