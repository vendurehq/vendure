import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { ID } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';

import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { Translated } from '../../../common/types/locale-types';
import { idsAreEqual } from '../../../common/utils';
import { Listing } from '../../../entity/listing/listing.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { StockLevel } from '../../../entity/stock-level/stock-level.entity';
import { Store } from '../../../entity/store/store.entity';
import { ProductVariantService } from '../../../service/services/product-variant.service';
import { SellerService } from '../../../service/services/seller.service';
import { StockLevelService } from '../../../service/services/stock-level.service';
import { StoreService } from '../../../service/services/store.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('Listing')
export class ListingEntityResolver {
    constructor(
        private productVariantService: ProductVariantService,
        private sellerService: SellerService,
        private storeService: StoreService,
        private requestContextCache: RequestContextCacheService,
        private stockLevelService: StockLevelService,
    ) {}

    @ResolveField()
    stockLevels(@Ctx() ctx: RequestContext, @Parent() listing: Listing): Promise<StockLevel[]> | null {
        return listing.sellerId == null
            ? null
            : this.stockLevelService.getStockLevelsOfSeller(ctx, listing.productVariantId, listing.sellerId);
    }

    @ResolveField()
    async store(@Ctx() ctx: RequestContext, @Parent() listing: Listing): Promise<Store | undefined> {
        return (await this.storeService.getStoreScope(ctx, listing.storeId)).store;
    }

    @ResolveField()
    async productVariant(
        @Ctx() ctx: RequestContext,
        @Parent() listing: Listing,
    ): Promise<Translated<ProductVariant> | undefined> {
        const scoped = await this.getScopedVariantLoader(ctx).load(listing.productVariantId);
        if (scoped) {
            return scoped;
        }
        if (listing.sellerId == null) {
            return undefined;
        }
        const canStoreOrGlobalReview =
            !ctx.isSellerContext &&
            (ctx.isGlobal || (ctx.store != null && idsAreEqual(ctx.store.id, listing.storeId)));
        const isOwnSellerListing = ctx.isSellerContext && idsAreEqual(ctx.sellerId, listing.sellerId);
        if (!canStoreOrGlobalReview && !isOwnSellerListing) {
            return undefined;
        }
        const raw = await this.getUnlistedVariantLoader(ctx).load(listing.productVariantId);
        if (!raw || raw.product?.deletedAt != null) {
            return undefined;
        }
        // A Seller reading its own Listing via the fallback may only read global products, never
        // another Store's private Store-owned product.
        if (isOwnSellerListing && (raw.product?.ownerStoreId != null || raw.product?.ownerSellerId != null)) {
            return undefined;
        }
        return raw;
    }

    private getScopedVariantLoader(
        ctx: RequestContext,
    ): DataLoader<ID, Translated<ProductVariant> | undefined> {
        return this.requestContextCache.get(
            ctx,
            'ListingEntityResolver.scopedVariantLoader',
            () =>
                new DataLoader<ID, Translated<ProductVariant> | undefined>(
                    async ids => {
                        const variants = await this.productVariantService.findByIds(ctx, [...ids]);
                        const byId = new Map<string, Translated<ProductVariant>>();
                        for (const variant of variants) {
                            if (variant.deletedAt == null) {
                                byId.set(String(variant.id), variant);
                            }
                        }
                        return ids.map(id => byId.get(String(id)));
                    },
                    { cacheKeyFn: id => String(id) },
                ),
        );
    }

    private getUnlistedVariantLoader(
        ctx: RequestContext,
    ): DataLoader<ID, Translated<ProductVariant> | undefined> {
        return this.requestContextCache.get(
            ctx,
            'ListingEntityResolver.unlistedVariantLoader',
            () =>
                new DataLoader<ID, Translated<ProductVariant> | undefined>(
                    async ids => {
                        const translated = await this.productVariantService.findUnlistedByIds(ctx, [...ids]);
                        const byId = new Map<string, Translated<ProductVariant>>();
                        for (const variant of translated) {
                            byId.set(String(variant.id), variant);
                        }
                        return ids.map(id => byId.get(String(id)));
                    },
                    { cacheKeyFn: id => String(id) },
                ),
        );
    }

    @ResolveField()
    async seller(@Ctx() ctx: RequestContext, @Parent() listing: Listing): Promise<Seller | undefined> {
        if (listing.sellerId == null) {
            return;
        }
        return (
            listing.seller ?? this.sellerService.findOne(ctx, listing.sellerId, { includeListedStores: true })
        );
    }
}
