import { Args, Info, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { ProductVariantListOptions } from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';
import { GraphQLResolveInfo } from 'graphql';

import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { CacheKey } from '../../../common/constants';
import { Translated } from '../../../common/types/locale-types';
import { idsAreEqual } from '../../../common/utils';
import { Asset } from '../../../entity/asset/asset.entity';
import { ProductStore } from '../../../entity/channel-assignment/channel-assignment.entities';
import { Channel } from '../../../entity/channel/channel.entity';
import { Collection } from '../../../entity/collection/collection.entity';
import { FacetValue } from '../../../entity/facet-value/facet-value.entity';
import { ProductOptionGroup } from '../../../entity/product-option-group/product-option-group.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { ChannelAssignmentService } from '../../../service/helpers/channel-assignment/channel-assignment.service';
import { LocaleStringHydrator } from '../../../service/helpers/locale-string-hydrator/locale-string-hydrator';
import { readableOrUndefined, toOwnerResult } from '../../../service/helpers/utils/owner-scope';
import { AssetService } from '../../../service/services/asset.service';
import { CollectionService } from '../../../service/services/collection.service';
import { FacetValueService } from '../../../service/services/facet-value.service';
import { ProductOptionGroupService } from '../../../service/services/product-option-group.service';
import { ProductVariantService } from '../../../service/services/product-variant.service';
import { ProductService } from '../../../service/services/product.service';
import { ApiType } from '../../common/get-api-type';
import { IdArgumentDecoder } from '../../common/id-argument-decoder';
import { RequestContext } from '../../common/request-context';
import { Api } from '../../decorators/api.decorator';
import { RelationPaths, Relations } from '../../decorators/relations.decorator';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('Product')
export class ProductEntityResolver {
    constructor(
        private productVariantService: ProductVariantService,
        private collectionService: CollectionService,
        private productOptionGroupService: ProductOptionGroupService,
        private assetService: AssetService,
        private facetValueService: FacetValueService,
        private localeStringHydrator: LocaleStringHydrator,
        private idArgumentDecoder: IdArgumentDecoder,
    ) {}

    @ResolveField()
    name(@Ctx() ctx: RequestContext, @Parent() product: Product): Promise<string> {
        return this.localeStringHydrator.hydrateLocaleStringField(ctx, product, 'name');
    }

    @ResolveField()
    slug(@Ctx() ctx: RequestContext, @Parent() product: Product): Promise<string> {
        return this.localeStringHydrator.hydrateLocaleStringField(ctx, product, 'slug');
    }

    @ResolveField()
    description(@Ctx() ctx: RequestContext, @Parent() product: Product): Promise<string> {
        return this.localeStringHydrator.hydrateLocaleStringField(ctx, product, 'description');
    }

    @ResolveField()
    languageCode(@Ctx() ctx: RequestContext, @Parent() product: Product): Promise<string> {
        return this.localeStringHydrator.hydrateLocaleStringField(ctx, product, 'languageCode');
    }

    @ResolveField()
    async variants(
        @Ctx() ctx: RequestContext,
        @Parent() product: Product,
        @Relations({ entity: ProductVariant, omit: ['assets'] }) relations: RelationPaths<ProductVariant>,
    ): Promise<Array<Translated<ProductVariant>>> {
        const { items: variants } = await this.productVariantService.getVariantsByProductId(
            ctx,
            product.id,
            {},
            relations,
        );
        return variants;
    }

    @ResolveField()
    async variantList(
        @Ctx() ctx: RequestContext,
        @Parent() product: Product,
        @Args() args: { options: ProductVariantListOptions },
        @Info() info: GraphQLResolveInfo,
        @Relations({ entity: ProductVariant, omit: ['assets'] }) relations: RelationPaths<ProductVariant>,
    ): Promise<PaginatedList<ProductVariant>> {
        const { options } = this.idArgumentDecoder.decode(info, args);
        return this.productVariantService.getVariantsByProductId(ctx, product.id, options, relations);
    }

    @ResolveField()
    async collections(
        @Ctx() ctx: RequestContext,
        @Parent() product: Product,
        @Api() apiType: ApiType,
    ): Promise<Array<Translated<Collection>>> {
        return this.collectionService.getCollectionsByProductId(ctx, product.id, apiType === 'shop');
    }

    @ResolveField()
    async optionGroups(
        @Info() info: any,
        @Ctx() ctx: RequestContext,
        @Parent() product: Product,
    ): Promise<Array<Translated<ProductOptionGroup>>> {
        return this.productOptionGroupService.getOptionGroupsByProductId(ctx, product.id);
    }

    @ResolveField()
    async facetValues(
        @Ctx() ctx: RequestContext,
        @Parent() product: Product,
        @Api() apiType: ApiType,
    ): Promise<Array<Translated<FacetValue>>> {
        if (product.facetValues?.length === 0) {
            return [];
        }
        const filteredFacetValues = product.facetValues?.[0]?.channels
            ? await this.facetValueService.findByIds(
                  ctx,
                  product.facetValues.map(facetValue => facetValue.id),
              )
            : await this.facetValueService.findByProductId(ctx, product.id);

        if (apiType === 'shop') {
            return filteredFacetValues.filter(fv => !fv.facet.isPrivate);
        } else {
            return filteredFacetValues;
        }
    }

    @ResolveField()
    async featuredAsset(@Ctx() ctx: RequestContext, @Parent() product: Product): Promise<Asset | undefined> {
        if (product.featuredAsset !== undefined) {
            // A featured Asset owned by another Store is not shown, as in getFeaturedAsset()
            return readableOrUndefined(ctx, product.featuredAsset);
        }
        return this.assetService.getFeaturedAsset(ctx, product);
    }

    @ResolveField()
    async assets(@Ctx() ctx: RequestContext, @Parent() product: Product): Promise<Asset[] | undefined> {
        return this.assetService.getEntityAssets(ctx, product);
    }
}

@Resolver('Product')
export class ProductAdminEntityResolver {
    constructor(
        private productService: ProductService,
        private channelAssignmentService: ChannelAssignmentService,
        private requestContextCache: RequestContextCacheService,
    ) {}

    /**
     * The per-Store `enabled` value in the Store of the active Channel: from the ProductStore row,
     * or, for a Product listed in the Store without a row, `true`. `false` if it is not listed.
     * The Products of one request are read together.
     */
    @ResolveField()
    async enabledInChannel(@Ctx() ctx: RequestContext, @Parent() product: Product): Promise<boolean> {
        // The row loaded with a list of the Store's Products
        // TODO(v4-channels P11-2): ctx.channelId is also the id of its Store while Channel exists.
        const loaded = this.channelAssignmentService.getLoadedAssignment<ProductStore>(
            Product,
            product,
            ctx.channelId,
        );
        if (loaded) {
            return loaded.enabled;
        }
        return this.requestContextCache
            .get(
                ctx,
                CacheKey.ProductEnabledInChannelLoader,
                () =>
                    new DataLoader<ID, boolean>(async ids => {
                        // TODO(v4-channels P11-2): ctx.channelId is also the id of its Store while Channel exists.
                        const rows = await this.channelAssignmentService.getAssignments<ProductStore>(
                            ctx,
                            Product,
                            [...ids],
                            ctx.channelId,
                        );
                        const withoutRow = ids.filter(id => !rows.has(String(id)));
                        const listed = await this.channelAssignmentService.getIdsListedInStore(
                            ctx,
                            Product,
                            withoutRow,
                            ctx.channelId,
                        );
                        return ids.map(id => rows.get(String(id))?.enabled ?? listed.has(String(id)));
                    }),
            )
            .load(product.id);
    }

    @ResolveField()
    async channels(@Ctx() ctx: RequestContext, @Parent() product: Product): Promise<Channel[]> {
        const channels = await this.requestContextCache
            .get(
                ctx,
                CacheKey.ProductChannelsLoader,
                () =>
                    new DataLoader<ID, Channel[]>(async ids => {
                        const channelsById = await this.productService.getChannelsOfProducts(ctx, [...ids]);
                        return ids.map(id => channelsById.get(String(id)) ?? []);
                    }),
            )
            .load(product.id);
        // TODO(v4-channels P11-2): the product's assignments point at Stores; Product.channels lists the Channels of those Stores until Channel is removed.
        return channels.filter(channel => (ctx.isGlobal ? true : idsAreEqual(channel.id, ctx.channelId)));
    }

    @ResolveField()
    owner(@Parent() product: Product) {
        return toOwnerResult(product);
    }
}
