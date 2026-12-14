import { Product, RequestContext } from '@vendure/core';
import { describe, expect, it, vi } from 'vitest';

import { ShopGetProductTool } from './get-product.tool';

function createTool(
    overrides: {
        product?: Partial<Product>;
        isOffered?: boolean;
        passesCatalogGates?: boolean;
        isProductVisibleToActiveBuyer?: boolean;
    } = {},
) {
    const product =
        'product' in overrides
            ? overrides.product
            : ({ id: 42, slug: 'test-product', name: 'Test Product', enabled: true } as Partial<Product>);
    const productService = {
        findOne: vi.fn().mockResolvedValue(product),
        findOneBySlug: vi.fn().mockResolvedValue(product),
    };
    const productVariantService = {
        getVariantsByProductId: vi.fn().mockResolvedValue({
            items: [{ id: 101, sku: 'SKU-1', name: 'Default' }],
            totalItems: 1,
        }),
    };
    const serializer = {
        product: vi.fn().mockReturnValue({ id: '42', slug: 'test-product', name: 'Test Product' }),
        variant: vi.fn().mockReturnValue({ id: '101', sku: 'SKU-1', name: 'Default' }),
    };
    const channelEnabledChecker = {
        isOffered: vi.fn().mockResolvedValue(overrides.isOffered ?? true),
        passesCatalogGates: vi.fn().mockResolvedValue(overrides.passesCatalogGates ?? true),
    };
    const buyerVisibilityService = {
        isProductVisibleToActiveBuyer: vi
            .fn()
            .mockResolvedValue(overrides.isProductVisibleToActiveBuyer ?? true),
    };

    const tool = new ShopGetProductTool(
        productService as any,
        productVariantService as any,
        serializer as any,
        channelEnabledChecker as any,
        buyerVisibilityService as any,
    );

    return {
        tool,
        productService,
        productVariantService,
        channelEnabledChecker,
        buyerVisibilityService,
    };
}

describe('ShopGetProductTool visibility and catalog gates', () => {
    const ctx = { apiType: 'shop' } as RequestContext;

    it('returns { product: null } when the product is not offered in the active Store', async () => {
        const { tool, productVariantService, channelEnabledChecker, buyerVisibilityService } = createTool({
            isOffered: false,
        });

        expect(await tool.execute(ctx, { id: '42' })).toEqual({ product: null });
        expect(channelEnabledChecker.isOffered).toHaveBeenCalledWith(
            ctx,
            Product,
            expect.objectContaining({ id: 42 }),
        );
        expect(channelEnabledChecker.passesCatalogGates).not.toHaveBeenCalled();
        expect(buyerVisibilityService.isProductVisibleToActiveBuyer).not.toHaveBeenCalled();
        expect(productVariantService.getVariantsByProductId).not.toHaveBeenCalled();
    });

    it('returns { product: null } when the product fails Market or SalesChannel catalog gates', async () => {
        const { tool, productVariantService, channelEnabledChecker, buyerVisibilityService } = createTool({
            isOffered: true,
            passesCatalogGates: false,
        });

        expect(await tool.execute(ctx, { slug: 'test-product' })).toEqual({ product: null });
        expect(channelEnabledChecker.passesCatalogGates).toHaveBeenCalledWith(ctx, Product, 42);
        expect(buyerVisibilityService.isProductVisibleToActiveBuyer).not.toHaveBeenCalled();
        expect(productVariantService.getVariantsByProductId).not.toHaveBeenCalled();
    });

    it('returns { product: null } when the product is hidden from the active buyer by BuyerVisibilityStrategy', async () => {
        const { tool, productVariantService, buyerVisibilityService } = createTool({
            isOffered: true,
            passesCatalogGates: true,
            isProductVisibleToActiveBuyer: false,
        });

        expect(await tool.execute(ctx, { id: '42' })).toEqual({ product: null });
        expect(buyerVisibilityService.isProductVisibleToActiveBuyer).toHaveBeenCalledWith(ctx, 42);
        expect(productVariantService.getVariantsByProductId).not.toHaveBeenCalled();
    });

    it('returns the product and its variants when offered, passing catalog gates, and visible to the buyer', async () => {
        const { tool, productVariantService, channelEnabledChecker, buyerVisibilityService } = createTool({
            isOffered: true,
            passesCatalogGates: true,
            isProductVisibleToActiveBuyer: true,
        });

        const result = await tool.execute(ctx, { id: '42' });
        expect(result.product).toMatchObject({
            id: '42',
            slug: 'test-product',
            variants: [{ id: '101', sku: 'SKU-1', name: 'Default' }],
        });
        expect(channelEnabledChecker.isOffered).toHaveBeenCalledOnce();
        expect(channelEnabledChecker.passesCatalogGates).toHaveBeenCalledWith(ctx, Product, 42);
        expect(buyerVisibilityService.isProductVisibleToActiveBuyer).toHaveBeenCalledWith(ctx, 42);
        expect(productVariantService.getVariantsByProductId).toHaveBeenCalledOnce();
    });
});
