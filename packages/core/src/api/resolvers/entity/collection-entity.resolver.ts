import { Logger } from '@nestjs/common';
import { Args, Info, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import {
    CollectionBreadcrumb,
    ConfigurableOperation,
    ProductVariantListOptions,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import DataLoader from 'dataloader';
import { GraphQLResolveInfo } from 'graphql';

import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { CacheKey } from '../../../common/constants';
import { Translated } from '../../../common/types/locale-types';
import { CollectionFilter } from '../../../config/catalog/collection-filter';
import { Asset, Collection, ProductVariant } from '../../../entity';
import { LocaleStringHydrator } from '../../../service/helpers/locale-string-hydrator/locale-string-hydrator';
import { readableOrUndefined } from '../../../service/helpers/utils/owner-scope';
import { AssetService } from '../../../service/services/asset.service';
import { CollectionService } from '../../../service/services/collection.service';
import { ProductVariantService } from '../../../service/services/product-variant.service';
import { ConfigurableOperationCodec } from '../../common/configurable-operation-codec';
import { ApiType } from '../../common/get-api-type';
import { IdArgumentDecoder } from '../../common/id-argument-decoder';
import { RequestContext } from '../../common/request-context';
import { Api } from '../../decorators/api.decorator';
import { RelationPaths, Relations } from '../../decorators/relations.decorator';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('Collection')
export class CollectionEntityResolver {
    constructor(
        private productVariantService: ProductVariantService,
        private collectionService: CollectionService,
        private assetService: AssetService,
        private localeStringHydrator: LocaleStringHydrator,
        private configurableOperationCodec: ConfigurableOperationCodec,
        private requestContextCache: RequestContextCacheService,
        private idArgumentDecoder: IdArgumentDecoder,
    ) {}

    @ResolveField()
    name(@Ctx() ctx: RequestContext, @Parent() collection: Collection): Promise<string> {
        return this.localeStringHydrator.hydrateLocaleStringField(ctx, collection, 'name');
    }

    @ResolveField()
    slug(@Ctx() ctx: RequestContext, @Parent() collection: Collection): Promise<string> {
        return this.localeStringHydrator.hydrateLocaleStringField(ctx, collection, 'slug');
    }

    @ResolveField()
    description(@Ctx() ctx: RequestContext, @Parent() collection: Collection): Promise<string> {
        return this.localeStringHydrator.hydrateLocaleStringField(ctx, collection, 'description');
    }

    @ResolveField()
    languageCode(@Ctx() ctx: RequestContext, @Parent() collection: Collection): Promise<string> {
        return this.localeStringHydrator.hydrateLocaleStringField(ctx, collection, 'languageCode');
    }

    @ResolveField()
    async productVariants(
        @Ctx() ctx: RequestContext,
        @Parent() collection: Collection,
        @Args() args: { options: ProductVariantListOptions },
        @Info() info: GraphQLResolveInfo,
        @Relations({ entity: ProductVariant, omit: ['assets'] }) relations: RelationPaths<ProductVariant>,
    ): Promise<PaginatedList<Translated<ProductVariant>>> {
        const { options } = this.idArgumentDecoder.decode(info, args);
        // In the Shop API, getVariantsByCollectionId() only returns variants available in the active
        // Channel (see ChannelEnabledChecker)
        return this.productVariantService.getVariantsByCollectionId(ctx, collection.id, options, relations);
    }

    @ResolveField()
    async productVariantCount(@Ctx() ctx: RequestContext, @Parent() collection: Collection): Promise<number> {
        const cachedCountsPromise = this.requestContextCache.get<Promise<Map<ID, number>>>(
            ctx,
            CacheKey.CollectionVariantCounts,
        );
        if (cachedCountsPromise) {
            const count = (await cachedCountsPromise).get(String(collection.id));
            if (count !== undefined) {
                return count;
            }
        }
        // Fallback if cache not available (e.g., single collection query) or if this collection was
        // not included in the cached counts (e.g. a nested parent or grandchild). Collections resolved
        // in the same tick are batched into a single query.
        return this.getProductVariantCountLoader(ctx).load(collection.id);
    }

    /**
     * `cache: false` batches without memoizing, so a write earlier in the request is not masked.
     */
    private getProductVariantCountLoader(ctx: RequestContext): DataLoader<ID, number> {
        return this.requestContextCache.get(
            ctx,
            CacheKey.CollectionVariantCountLoader,
            () =>
                new DataLoader<ID, number>(
                    async ids => {
                        const counts = await this.collectionService.getProductVariantCounts(
                            ctx,
                            unique([...ids]),
                        );
                        return ids.map(id => counts.get(String(id)) ?? 0);
                    },
                    { cache: false },
                ),
        );
    }

    /**
     * Whether the context may read the Collection, with the checks of Collections resolved in the
     * same tick batched into one query. `cache: false`, so a write earlier in the request is not
     * masked.
     */
    private isReadable(ctx: RequestContext, collection: Collection): Promise<boolean> {
        if (collection.isRoot) {
            return Promise.resolve(true);
        }
        return this.requestContextCache
            .get(
                ctx,
                CacheKey.CollectionReadableLoader,
                () =>
                    new DataLoader<Collection, boolean, string>(
                        async collections => {
                            const readable = await this.collectionService.filterReadable(ctx, [
                                ...collections,
                            ]);
                            const ids = new Set(readable.map(c => String(c.id)));
                            return collections.map(c => ids.has(String(c.id)));
                        },
                        { cache: false, cacheKeyFn: c => String(c.id) },
                    ),
            )
            .load(collection);
    }

    @ResolveField()
    async breadcrumbs(
        @Ctx() ctx: RequestContext,
        @Parent() collection: Collection,
    ): Promise<CollectionBreadcrumb[]> {
        const cachedBreadcrumbsPromise = this.requestContextCache.get<
            Promise<Map<ID, CollectionBreadcrumb[]>>
        >(ctx, CacheKey.CollectionBreadcrumbs);
        if (cachedBreadcrumbsPromise) {
            const breadcrumbsMap = await cachedBreadcrumbsPromise;
            const breadcrumbs = breadcrumbsMap.get(collection.id);
            if (breadcrumbs) {
                return breadcrumbs;
            }
        }
        // Fallback to single-collection resolution if cache not available (e.g., single
        // collection query)
        return this.collectionService.getBreadcrumbs(ctx, collection);
    }

    @ResolveField()
    async parent(
        @Ctx() ctx: RequestContext,
        @Parent() collection: Collection,
        @Api() apiType: ApiType,
    ): Promise<Collection | undefined> {
        let parent: Collection | undefined;
        if (collection.parent) {
            // A loaded parent is not scoped to what the context may read
            parent = (await this.isReadable(ctx, collection.parent)) ? collection.parent : undefined;
        } else {
            parent = await this.collectionService.getParent(ctx, collection.id);
        }
        return apiType === 'shop' && parent?.isPrivate ? undefined : parent;
    }

    @ResolveField()
    async children(
        @Ctx() ctx: RequestContext,
        @Parent() collection: Collection,
        @Api() apiType: ApiType,
    ): Promise<Collection[]> {
        let children: Collection[] = [];
        if (collection.children) {
            // Loaded children are not scoped to what the context may read
            const readable = await Promise.all(collection.children.map(c => this.isReadable(ctx, c)));
            children = collection.children
                .filter((_, i) => readable[i])
                .sort((a, b) => a.position - b.position);
        } else {
            children = (await this.collectionService.getChildren(ctx, collection.id)) as any;
        }
        return children.filter(c => (apiType === 'shop' ? !c.isPrivate : true));
    }

    @ResolveField()
    async featuredAsset(
        @Ctx() ctx: RequestContext,
        @Parent() collection: Collection,
    ): Promise<Asset | undefined> {
        if (collection.featuredAsset !== undefined) {
            // A featured Asset owned by another Store is not shown, as in getFeaturedAsset()
            return readableOrUndefined(ctx, collection.featuredAsset);
        }
        return this.assetService.getFeaturedAsset(ctx, collection);
    }

    @ResolveField()
    async assets(@Ctx() ctx: RequestContext, @Parent() collection: Collection): Promise<Asset[] | undefined> {
        return this.assetService.getEntityAssets(ctx, collection);
    }

    @ResolveField()
    filters(@Ctx() ctx: RequestContext, @Parent() collection: Collection): ConfigurableOperation[] {
        try {
            return this.configurableOperationCodec.encodeConfigurableOperationIds(
                CollectionFilter,
                collection.filters,
            );
        } catch (e: any) {
            Logger.error(
                `Could not decode the collection filter arguments for "${collection.name}" (id: ${
                    collection.id
                }). Error message: ${JSON.stringify(e.message)}`,
            );
            return [];
        }
    }
}
