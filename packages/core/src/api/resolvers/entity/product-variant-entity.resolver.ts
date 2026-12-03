import { Args, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import {
    CurrencyCode,
    ProductVariantPrice,
    StockMovementListOptions,
} from '@vendure/common/lib/generated-types';
import { PaginatedList } from '@vendure/common/lib/shared-types';

import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { Translated } from '../../../common/types/locale-types';
import { idsAreEqual } from '../../../common/utils';
import { Asset, Channel, FacetValue, Product, ProductOption, StockLevel, TaxRate } from '../../../entity';
import { ProductVariantChannel } from '../../../entity/channel-assignment/channel-assignment.entities';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { StockMovement } from '../../../entity/stock-movement/stock-movement.entity';
import { ChannelAssignmentService } from '../../../service/helpers/channel-assignment/channel-assignment.service';
import { LocaleStringHydrator } from '../../../service/helpers/locale-string-hydrator/locale-string-hydrator';
import { isReadableOwned, readableOrUndefined } from '../../../service/helpers/utils/owner-scope';
import { AssetService } from '../../../service/services/asset.service';
import { ProductVariantService } from '../../../service/services/product-variant.service';
import { StockLevelService } from '../../../service/services/stock-level.service';
import { StockMovementService } from '../../../service/services/stock-movement.service';
import { ApiType } from '../../common/get-api-type';
import { RequestContext } from '../../common/request-context';
import { Api } from '../../decorators/api.decorator';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('ProductVariant')
export class ProductVariantEntityResolver {
    constructor(
        private productVariantService: ProductVariantService,
        private assetService: AssetService,
        private localeStringHydrator: LocaleStringHydrator,
        private requestContextCache: RequestContextCacheService,
    ) {}

    @ResolveField()
    async name(@Ctx() ctx: RequestContext, @Parent() productVariant: ProductVariant): Promise<string> {
        return this.localeStringHydrator.hydrateLocaleStringField(ctx, productVariant, 'name');
    }

    @ResolveField()
    async languageCode(
        @Ctx() ctx: RequestContext,
        @Parent() productVariant: ProductVariant,
    ): Promise<string> {
        return this.localeStringHydrator.hydrateLocaleStringField(ctx, productVariant, 'languageCode');
    }

    @ResolveField()
    async price(@Ctx() ctx: RequestContext, @Parent() productVariant: ProductVariant): Promise<number> {
        return this.productVariantService.hydratePriceFields(ctx, productVariant, 'price');
    }

    @ResolveField()
    async priceWithTax(
        @Ctx() ctx: RequestContext,
        @Parent() productVariant: ProductVariant,
    ): Promise<number> {
        return this.productVariantService.hydratePriceFields(ctx, productVariant, 'priceWithTax');
    }

    @ResolveField()
    async currencyCode(
        @Ctx() ctx: RequestContext,
        @Parent() productVariant: ProductVariant,
    ): Promise<CurrencyCode> {
        return this.productVariantService.hydratePriceFields(ctx, productVariant, 'currencyCode');
    }

    @ResolveField()
    async taxRateApplied(
        @Ctx() ctx: RequestContext,
        @Parent() productVariant: ProductVariant,
    ): Promise<TaxRate> {
        return this.productVariantService.hydratePriceFields(ctx, productVariant, 'taxRateApplied');
    }

    @ResolveField()
    async product(
        @Ctx() ctx: RequestContext,
        @Parent() productVariant: ProductVariant,
    ): Promise<Product | undefined> {
        if (productVariant.product?.name) {
            return productVariant.product;
        }

        return this.requestContextCache.get(
            ctx,
            `ProductVariantEntityResolver.product(${productVariant.productId})`,
            () => this.productVariantService.getProductForVariant(ctx, productVariant),
        );
    }

    @ResolveField()
    async assets(
        @Ctx() ctx: RequestContext,
        @Parent() productVariant: ProductVariant,
    ): Promise<Asset[] | undefined> {
        return this.assetService.getEntityAssets(ctx, productVariant);
    }

    @ResolveField()
    async featuredAsset(
        @Ctx() ctx: RequestContext,
        @Parent() productVariant: ProductVariant,
    ): Promise<Asset | undefined> {
        if (productVariant.featuredAsset !== undefined) {
            // A featured Asset owned by another Store is not shown, as in getFeaturedAsset()
            return readableOrUndefined(ctx, productVariant.featuredAsset);
        }
        return this.assetService.getFeaturedAsset(ctx, productVariant);
    }

    @ResolveField()
    async options(
        @Ctx() ctx: RequestContext,
        @Parent() productVariant: ProductVariant,
    ): Promise<Array<Translated<ProductOption>>> {
        if (productVariant.options) {
            return productVariant.options as Array<Translated<ProductOption>>;
        }
        return this.productVariantService.getOptionsForVariant(ctx, productVariant.id);
    }

    @ResolveField()
    async facetValues(
        @Ctx() ctx: RequestContext,
        @Parent() productVariant: ProductVariant,
        @Api() apiType: ApiType,
    ): Promise<Array<Translated<FacetValue>>> {
        if (productVariant.facetValues?.length === 0) {
            return [];
        }
        let facetValues: Array<Translated<FacetValue>>;
        if (productVariant.facetValues?.[0]?.channels) {
            // Loaded with the variant, with all their Channels.
            // A Store sees the global FacetValues and its own, even on a global variant.
            facetValues = (productVariant.facetValues as Array<Translated<FacetValue>>).filter(
                fv => fv.channels.some(c => idsAreEqual(c.id, ctx.channelId)) && isReadableOwned(ctx, fv),
            );
        } else {
            // Already limited to the active Channel.
            facetValues = await this.productVariantService.getFacetValuesForVariant(ctx, productVariant.id);
        }
        return facetValues.filter(fv => !(apiType === 'shop' && fv.facet.isPrivate));
    }

    @ResolveField()
    async stockLevel(@Ctx() ctx: RequestContext, @Parent() productVariant: ProductVariant): Promise<string> {
        return this.productVariantService.getDisplayStockLevel(ctx, productVariant);
    }
}

@Resolver('ProductVariant')
export class ProductVariantAdminEntityResolver {
    constructor(
        private productVariantService: ProductVariantService,
        private stockMovementService: StockMovementService,
        private stockLevelService: StockLevelService,
        private channelAssignmentService: ChannelAssignmentService,
    ) {}

    /**
     * The per-channel `enabled` value in the active Channel, from the ProductVariantChannel row. `false` if
     * it is not assigned to the active Channel.
     */
    @ResolveField()
    async enabledInChannel(
        @Ctx() ctx: RequestContext,
        @Parent() productVariant: ProductVariant,
    ): Promise<boolean> {
        const assignment = await this.channelAssignmentService.getAssignment<ProductVariantChannel>(
            ctx,
            ProductVariant,
            productVariant,
        );
        return assignment?.enabled ?? false;
    }

    @ResolveField()
    async stockMovements(
        @Ctx() ctx: RequestContext,
        @Parent() productVariant: ProductVariant,
        @Args() args: { options: StockMovementListOptions },
    ): Promise<PaginatedList<StockMovement>> {
        return this.stockMovementService.getStockMovementsByProductVariantId(
            ctx,
            productVariant.id,
            args.options,
        );
    }

    @ResolveField()
    async tracksInventory(
        @Ctx() ctx: RequestContext,
        @Parent() productVariant: ProductVariant,
    ): Promise<boolean> {
        return !(await this.stockLevelService.hasUntrackedStock(ctx, productVariant));
    }

    @ResolveField()
    async stockOnHand(@Ctx() ctx: RequestContext, @Parent() productVariant: ProductVariant): Promise<number> {
        const { stockOnHand } = await this.stockLevelService.getAvailableStock(ctx, productVariant.id, {
            productVariant,
        });
        return stockOnHand;
    }

    @ResolveField()
    async stockAllocated(
        @Ctx() ctx: RequestContext,
        @Parent() productVariant: ProductVariant,
        @Args() args: { options: StockMovementListOptions },
    ): Promise<number> {
        const { stockAllocated } = await this.stockLevelService.getAvailableStock(ctx, productVariant.id, {
            productVariant,
        });
        return stockAllocated;
    }

    @ResolveField()
    async channels(@Ctx() ctx: RequestContext, @Parent() productVariant: ProductVariant): Promise<Channel[]> {
        const channels = await this.productVariantService.getProductVariantChannels(ctx, productVariant.id);
        // TODO(v4-channels P1-3): filters the variant's channels to this channel; variant assignments become Listings.
        return channels.filter(channel => (ctx.isGlobal ? true : idsAreEqual(channel.id, ctx.channelId)));
    }

    @ResolveField()
    async stockLevels(
        @Ctx() ctx: RequestContext,
        @Parent() productVariant: ProductVariant,
    ): Promise<StockLevel[]> {
        return this.stockLevelService.getStockLevelsForVariant(ctx, productVariant.id);
    }

    @ResolveField()
    async prices(
        @Ctx() ctx: RequestContext,
        @Parent() productVariant: ProductVariant,
    ): Promise<ProductVariantPrice[]> {
        if (productVariant.productVariantPrices) {
            return productVariant.productVariantPrices.filter(pvp =>
                // TODO(v4-channels P2-4): selects the ProductVariantPrice of this channel; prices become base price-list entries that apply per Market.
                idsAreEqual(pvp.channelId, ctx.channelId),
            );
        }
        return this.productVariantService.getProductVariantPrices(ctx, productVariant.id);
    }
}
