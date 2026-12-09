import { Args, Info, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { ProductVariantListOptions } from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { GraphQLResolveInfo } from 'graphql';

import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { CacheKey } from '../../../common/constants';
import { Translated } from '../../../common/types/locale-types';
import { Asset } from '../../../entity/asset/asset.entity';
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

import {
    resolveChannelsOfMember,
    resolveEnabledInStore,
    resolveStoreIdsOfMember,
} from './store-membership-fields';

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
        if (ctx.apiType === 'shop') {
            return this.productVariantService.loadVariantsByProductId(ctx, product.id, relations);
        }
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
        // TODO(v4-channels P8-1): in the Shop API, the options of variants the buyer may not see are still listed.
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

    @ResolveField()
    enabledInChannel(@Ctx() ctx: RequestContext, @Parent() product: Product): Promise<boolean> {
        return resolveEnabledInStore(
            ctx,
            this.requestContextCache,
            this.channelAssignmentService,
            Product,
            CacheKey.ProductEnabledInChannelLoader,
            product,
        );
    }

    @ResolveField()
    storeIds(@Ctx() ctx: RequestContext, @Parent() product: Product): Promise<ID[]> {
        return resolveStoreIdsOfMember(
            ctx,
            this.requestContextCache,
            this.channelAssignmentService,
            Product,
            CacheKey.ProductStoreIdsLoader,
            product.id,
        );
    }

    @ResolveField()
    channels(@Ctx() ctx: RequestContext, @Parent() product: Product): Promise<Channel[]> {
        return resolveChannelsOfMember(
            ctx,
            this.requestContextCache,
            this.channelAssignmentService,
            Product,
            CacheKey.ProductChannelsLoader,
            product.id,
        );
    }

    @ResolveField()
    owner(@Parent() product: Product) {
        return toOwnerResult(product);
    }
}
