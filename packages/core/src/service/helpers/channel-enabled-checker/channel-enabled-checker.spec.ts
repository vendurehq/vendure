import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { carriedCatalogPrices, catalogPriceScopeKey } from '../price-list-resolver/carried-catalog-prices';

import { ChannelEnabledChecker } from './channel-enabled-checker';
import { getIdsPricedInStore } from './variant-price-rule';

vi.mock('./variant-price-rule', () => ({
    getIdsPricedInStore: vi.fn((_connection, _ctx, ids: string[]) =>
        Promise.resolve(new Set(ids.map(String))),
    ),
    pricedInStoreCondition: vi.fn(),
}));

const price = { price: 100, pricesIncludeTax: null, priceListId: 1, priceListCode: 'base' };

describe('ChannelEnabledChecker', () => {
    const ctx = { storeId: 1 } as unknown as RequestContext;
    let checker: ChannelEnabledChecker;

    beforeEach(() => {
        vi.mocked(getIdsPricedInStore).mockClear();
        const channelAssignmentService = {
            getAssignment: () => Promise.resolve({ status: 'APPROVED' }),
            getMetadataOrThrow: () => ({ listedWhen: { property: 'status', listed: 'APPROVED' } }),
        };
        checker = new ChannelEnabledChecker(
            channelAssignmentService as any,
            {} as any,
            new RequestContextCacheService(),
            // No Market exclusions and no assortment list
            { hasCatalogLinks: () => Promise.resolve(false) } as any,
        );
    });

    function variantPricedIn(storeId: number, priced: boolean) {
        const variant = new ProductVariant({ id: 'v1', enabled: true });
        carriedCatalogPrices(variant).set(
            catalogPriceScopeKey({ storeId, marketId: 1, currencyCode: CurrencyCode.USD }),
            priced ? { shop: price, sellers: new Map() } : null,
        );
        return variant;
    }

    it('reads no price for a variant which carries a catalog price in the Store', async () => {
        await expect(checker.isEnabled(ctx, ProductVariant, variantPricedIn(1, true))).resolves.toBe(true);
        expect(getIdsPricedInStore).not.toHaveBeenCalled();
    });

    // A variant with no catalog price in the currency can still be priced in another one
    it('reads the price of a variant which carries no catalog price in the Store', async () => {
        await expect(checker.isEnabled(ctx, ProductVariant, variantPricedIn(1, false))).resolves.toBe(true);
        expect(getIdsPricedInStore).toHaveBeenCalledTimes(1);
    });

    it('reads the price of a variant priced only in another Store', async () => {
        await expect(checker.isEnabled(ctx, ProductVariant, variantPricedIn(2, true))).resolves.toBe(true);
        expect(getIdsPricedInStore).toHaveBeenCalledTimes(1);
    });
});
