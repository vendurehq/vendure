/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { DefaultTaxZoneStrategy } from '../../../config/tax/default-tax-zone-strategy';
import { Order } from '../../../entity/order/order.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { MutableRequestContext } from '../../../plugin/default-search-plugin/indexer/mutable-request-context';
import {
    MockTaxRateService,
    storeScopeOf,
    taxCategoryStandard,
    zoneDefault,
    zoneOther,
} from '../../../testing/order-test-utils';
import { OrderTaxTargetResolver } from '../order-pricing/order-tax-target-resolver';
import { translateEntity } from '../utils/translate-entity';

import { ProductPriceApplicator } from './product-price-applicator';

/**
 * A stand-in for the price-list resolver: returns the stored catalog prices of the requested variants
 * in the Store of the scope, and records each call.
 */
function createResolver(stored: Array<{ variantId: string; storeId: string; price: number }>) {
    const queries: Array<{ variantIds: string[]; storeId: string }> = [];
    const resolver = {
        resolveCatalogPrices: (_ctx: unknown, variantIds: string[], scope: { storeId: string }) => {
            queries.push({ variantIds: [...variantIds], storeId: String(scope.storeId) });
            return Promise.resolve(
                new Map(
                    stored
                        .filter(r => variantIds.includes(r.variantId) && r.storeId === String(scope.storeId))
                        .map(r => [
                            r.variantId,
                            {
                                price: r.price,
                                pricesIncludeTax: null,
                                priceListId: 'list',
                                priceListCode: 'base',
                            },
                        ]),
                ),
            );
        },
    };
    return { resolver, queries };
}

type CatalogPricesResolver = {
    resolveCatalogPrices: (...args: any[]) => Promise<Map<string, unknown>>;
};

/**
 * Gives a stand-in that resolves the shop's catalog prices `resolveCatalogOffers()` too, with no
 * Seller offers, as the applicator reads them.
 */
function withCatalogOffers(resolver: CatalogPricesResolver) {
    return {
        ...resolver,
        resolveCatalogOffers: (...args: any[]) =>
            resolver
                .resolveCatalogPrices(...args)
                .then(prices => new Map([...prices].map(([id, shop]) => [id, { shop, sellers: new Map() }]))),
    };
}

describe('ProductPriceApplicator', () => {
    function createApplicator(
        resolver: unknown = createResolver([
            { variantId: 'variant-1', storeId: 'store-a', price: 1000 },
            { variantId: 'variant-1', storeId: 'store-b', price: 1000 },
        ]).resolver,
    ) {
        const requestCache = new RequestContextCacheService();
        const mockConfigService = {
            taxOptions: {
                taxZoneStrategy: new DefaultTaxZoneStrategy(),
            },
            catalogOptions: {
                productVariantPriceCalculationStrategy: {
                    calculate: async ({ inputPrice, inputPriceIncludesTax, ctx }: any) => ({
                        price: inputPrice,
                        priceIncludesTax: inputPriceIncludesTax ?? ctx.requireMarket().pricesIncludeTax,
                    }),
                },
            },
        };
        const mockZoneService = { getAllWithMembers: () => [zoneDefault, zoneOther] };
        const mockTaxRateService = new MockTaxRateService();

        // Manually construct to avoid NestJS DI circular dependency issues
        const applicator = new (ProductPriceApplicator as any)(
            mockConfigService,
            mockTaxRateService,
            new (OrderTaxTargetResolver as any)(
                mockConfigService,
                mockZoneService,
                mockTaxRateService,
                requestCache,
            ),
            requestCache,
            withCatalogOffers(resolver as CatalogPricesResolver),
        ) as ProductPriceApplicator;

        return applicator;
    }

    it('applies correct tax zone per Store with MutableRequestContext', async () => {
        const applicator = createApplicator();

        const storeA = storeScopeOf({ id: 'store-a', defaultTaxZone: zoneDefault });
        const storeB = storeScopeOf({ id: 'store-b', defaultTaxZone: zoneOther });

        const ctx = new MutableRequestContext({
            apiType: 'admin',
            ...storeA,
            authorizedAsOwnerOnly: false,
            isAuthorized: true,
            session: {} as any,
        });

        const createVariant = () =>
            new ProductVariant({
                id: 'variant-1',
                taxCategory: taxCategoryStandard,
            });

        // Apply price with Store A (zoneDefault = 20% standard tax)
        ctx.setScope(storeA);
        const variantA = createVariant();
        await applicator.applyStorePriceAndTax(variantA, ctx);
        expect(variantA.taxRateApplied.value).toBe(20);

        // Switch to Store B (zoneOther = 15% standard tax)
        ctx.setScope(storeB);
        const variantB = createVariant();
        await applicator.applyStorePriceAndTax(variantB, ctx);

        // Without the fix, this would return 20 (Store A's cached tax zone)
        expect(variantB.taxRateApplied.value).toBe(15);

        // Switch back to Store A to verify its cache entry is intact
        ctx.setScope(storeA);
        const variantA2 = createVariant();
        await applicator.applyStorePriceAndTax(variantA2, ctx);
        expect(variantA2.taxRateApplied.value).toBe(20);
    });

    // The variants of an Order and the lines of the Order are taxed in the same Zone
    it('resolves the tax Zone of an Order once for the Order and its variants', async () => {
        const applicator = createApplicator();
        const resolver: OrderTaxTargetResolver = (applicator as any).taxTargetResolver;
        const { taxZoneStrategy } = (resolver as any).configService.taxOptions;
        const determineTaxZone = vi.spyOn(taxZoneStrategy, 'determineTaxZone');
        const ctx = new RequestContext({
            apiType: 'shop',
            ...storeScopeOf({ id: 'store-a', defaultTaxZone: zoneDefault }),
            authorizedAsOwnerOnly: false,
            isAuthorized: true,
        });
        const order = new Order({ id: 'order-1' });

        const { zone } = await resolver.determineTaxTarget(ctx, order);
        const variant = await applicator.applyStorePriceAndTax(
            new ProductVariant({ id: 'variant-1', taxCategory: taxCategoryStandard }),
            ctx,
            order,
        );

        expect(determineTaxZone).toHaveBeenCalledTimes(1);
        expect(variant.taxRateApplied.zone!.id).toBe(zone.id);
    });

    // Only a Seller context and a global context may have no Store, and so no Market
    describe('a context without a Market', () => {
        const storeA = storeScopeOf({ id: 'store-a', defaultTaxZone: zoneDefault });
        const contextOptions = {
            apiType: 'admin' as const,
            authorizedAsOwnerOnly: false,
            isAuthorized: true,
        };
        const variant = () => new ProductVariant({ id: 'variant-1', taxCategory: taxCategoryStandard });

        it('gives no catalog price in a global context without a Store', async () => {
            const ctx = new RequestContext({ ...contextOptions, isGlobal: true });
            expect([ctx.store, ctx.market]).toEqual([undefined, undefined]);
            const priced = await createApplicator().applyStorePriceAndTax(variant(), ctx);
            expect([priced.listPrice, priced.listPriceList]).toEqual([null, null]);
        });

        it('gives no catalog price in a Seller context without a Store', async () => {
            const ctx = new RequestContext({
                ...contextOptions,
                seller: new Seller({ id: 'seller-1', name: 'Seller' }),
            });
            expect([ctx.store, ctx.market]).toEqual([undefined, undefined]);
            const priced = await createApplicator().applyStorePriceAndTax(variant(), ctx);
            expect([priced.listPrice, priced.listPriceList]).toEqual([null, null]);
        });

        it('throws in a Store context without a Market', async () => {
            const ctx = new RequestContext({
                ...contextOptions,
                ...storeA,
                market: undefined,
            });
            expect(ctx.store).toBeDefined();
            expect(ctx.market).toBeUndefined();
            await expect(createApplicator().applyStorePriceAndTax(variant(), ctx)).rejects.toThrow(
                'error.request-context-scope-not-set',
            );
        });
    });

    describe('resolving the catalog prices of the active Store', () => {
        const storeA = storeScopeOf({ id: 'store-a', defaultTaxZone: zoneDefault });
        const storeB = storeScopeOf({ id: 'store-b', defaultTaxZone: zoneDefault });
        const stored = [
            { variantId: 'v1', storeId: 'store-a', price: 1000 },
            { variantId: 'v1', storeId: 'store-b', price: 2000 },
            { variantId: 'v2', storeId: 'store-a', price: 3000 },
        ];
        const createCtx = () =>
            new MutableRequestContext({
                apiType: 'admin',
                ...storeA,
                authorizedAsOwnerOnly: false,
                isAuthorized: true,
                session: {} as any,
            });

        it('resolves every variant priced in the same tick in one query', async () => {
            const { resolver, queries } = createResolver(stored);
            const applicator = createApplicator(resolver);
            const ctx = createCtx();
            const v1 = new ProductVariant({ id: 'v1', taxCategory: taxCategoryStandard });
            const v2 = new ProductVariant({ id: 'v2', taxCategory: taxCategoryStandard });

            await Promise.all([
                applicator.applyStorePriceAndTax(v1, ctx),
                applicator.applyStorePriceAndTax(v2, ctx),
            ]);

            expect(v1.listPrice).toBe(1000);
            expect(v2.listPrice).toBe(3000);
            expect(v1.listPriceList).toEqual({ id: 'list', code: 'base' });
            expect(queries).toEqual([{ variantIds: ['v1', 'v2'], storeId: 'store-a' }]);
        });

        it('preloadStorePrices() resolves a list in one query', async () => {
            const { resolver, queries } = createResolver(stored);
            const applicator = createApplicator(resolver);
            const ctx = createCtx();
            const variants = ['v1', 'v2'].map(
                id => new ProductVariant({ id, taxCategory: taxCategoryStandard }),
            );

            await applicator.preloadStorePrices(ctx, variants);
            for (const variant of variants) {
                await applicator.applyStorePriceAndTax(variant, ctx);
            }

            expect(variants.map(v => v.listPrice)).toEqual([1000, 3000]);
            expect(queries.length).toBe(1);
        });

        it('gives no price, and no query, without a price', async () => {
            const { resolver } = createResolver(stored);
            const applicator = createApplicator(resolver);
            const variant = new ProductVariant({ id: 'v3', taxCategory: taxCategoryStandard });

            await applicator.applyStorePriceAndTax(variant, createCtx());

            expect(variant.listPrice).toBeNull();
            expect(variant.price).toBeNull();
            expect(variant.listPriceList).toBeNull();
        });

        it('passes the list setting of pricesIncludeTax to the calculation strategy', async () => {
            const resolver = {
                resolveCatalogPrices: () =>
                    Promise.resolve(
                        new Map([
                            [
                                'v1',
                                { price: 1200, pricesIncludeTax: true, priceListId: 'l', priceListCode: 'c' },
                            ],
                        ]),
                    ),
            };
            const applicator = createApplicator(resolver);
            const variant = new ProductVariant({ id: 'v1', taxCategory: taxCategoryStandard });

            await applicator.applyStorePriceAndTax(variant, createCtx());

            expect(variant.listPriceIncludesTax).toBe(true);
        });

        // The field resolvers price the translated copy which a service returns.
        it('carries the prices to a translated copy of the variant', async () => {
            const { resolver, queries } = createResolver(stored);
            const applicator = createApplicator(resolver);
            const ctx = createCtx();
            const variant = new ProductVariant({
                id: 'v1',
                taxCategory: taxCategoryStandard,
                translations: [{ languageCode: LanguageCode.en, name: 'Variant 1' }],
            });

            await applicator.applyStorePriceAndTax(variant, ctx);
            const copy = translateEntity(variant, LanguageCode.en);
            await applicator.applyStorePriceAndTax(copy, ctx);

            expect(copy.listPrice).toBe(1000);
            expect(queries.length).toBe(1);
        });

        // The search indexer prices one variant object in every Store of its product in turn.
        it('resolves each Store in turn, and carries the prices of each', async () => {
            const { resolver, queries } = createResolver(stored);
            const applicator = createApplicator(resolver);
            const ctx = createCtx();
            const variant = new ProductVariant({ id: 'v1', taxCategory: taxCategoryStandard });

            await applicator.applyStorePriceAndTax(variant, ctx);
            expect(variant.listPrice).toBe(1000);
            ctx.setScope(storeB);
            await applicator.applyStorePriceAndTax(variant, ctx);
            expect(variant.listPrice).toBe(2000);
            ctx.setScope(storeA);
            await applicator.applyStorePriceAndTax(variant, ctx);
            expect(variant.listPrice).toBe(1000);

            expect(queries.map(q => q.storeId)).toEqual(['store-a', 'store-b']);
        });
    });
});
