import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { describe, expect, it } from 'vitest';

import {
    carriedCatalogPrices,
    carriesCatalogPriceInStore,
    catalogPriceScopeKey,
    shareCarriedCatalogPrices,
} from './carried-catalog-prices';

const price = {
    shop: { price: 100, pricesIncludeTax: null, priceListId: 1, priceListCode: 'base' },
    sellers: new Map(),
};
const scope = (storeId: number, marketId = 1) => ({
    storeId,
    marketId,
    currencyCode: CurrencyCode.USD,
});

describe('carried catalog prices', () => {
    it('keeps the prices out of the enumerable properties', () => {
        const variant = { id: 1 };
        carriedCatalogPrices(variant).set(catalogPriceScopeKey(scope(1)), price);

        expect(Object.keys(variant)).toEqual(['id']);
        expect(JSON.stringify(variant)).toBe('{"id":1}');
        expect(carriedCatalogPrices(variant).size).toBe(1);
    });

    it('shows a price in the Store only when one is carried there', () => {
        const variant = { id: 1 };
        expect(carriesCatalogPriceInStore(variant, 1)).toBe(false);

        carriedCatalogPrices(variant).set(catalogPriceScopeKey(scope(1)), null);
        carriedCatalogPrices(variant).set(catalogPriceScopeKey(scope(2)), price);

        expect(carriesCatalogPriceInStore(variant, 1)).toBe(false);
        expect(carriesCatalogPriceInStore(variant, 2)).toBe(true);
        // Store 2 is not a prefix match of Store 21
        expect(carriesCatalogPriceInStore(variant, 21)).toBe(false);
    });

    it('shares the prices with another object of the variant', () => {
        const from = { id: 1 };
        const to = { id: 1 };
        carriedCatalogPrices(from).set(catalogPriceScopeKey(scope(1)), price);

        shareCarriedCatalogPrices(from, to);
        carriedCatalogPrices(to).set(catalogPriceScopeKey(scope(1, 2)), price);

        expect(carriedCatalogPrices(to)).toBe(carriedCatalogPrices(from));
        expect(carriedCatalogPrices(from).size).toBe(2);
    });
});
