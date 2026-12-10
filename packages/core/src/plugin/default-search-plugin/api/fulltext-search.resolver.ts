import { Permission, QuerySearchArgs } from '@vendure/common/lib/generated-types';
import { GraphQLResolveInfo } from 'graphql';

import { isFieldInSelection } from '../../../api/common/is-field-in-selection';
import { RequestContext } from '../../../api/common/request-context';
import { Allow } from '../../../api/decorators/allow.decorator';
import { Ctx } from '../../../api/decorators/request-context.decorator';
import { SearchResolver as BaseSearchResolver } from '../../../api/resolvers/admin/search.resolver';
import { ForbiddenError } from '../../../common/error/errors';
import {
    Args,
    Info,
    Mutation,
    Parent,
    Query,
    ResolveField,
    Resolver,
} from '../../../common/nestjs-graphql-internals';
import { Collection } from '../../../entity/collection/collection.entity';
import { FacetValue } from '../../../entity/facet-value/facet-value.entity';
import { FulltextSearchResult, FulltextSearchService } from '../fulltext-search.service';
import { SearchJobBufferService } from '../search-job-buffer/search-job-buffer.service';
import { SearchStrategyInclude } from '../search-strategy/search-strategy';

@Resolver('SearchResponse')
export class ShopFulltextSearchResolver implements Pick<
    BaseSearchResolver,
    'search' | 'facetValues' | 'collections'
> {
    constructor(private readonly fulltextSearchService: FulltextSearchService) {}

    @Query()
    @Allow(Permission.Public)
    async search(
        @Ctx() ctx: RequestContext,
        @Args() args: QuerySearchArgs,
        @Info() info: GraphQLResolveInfo,
    ): Promise<FulltextSearchResult> {
        return this.fulltextSearchService.search(ctx, args.input, true, includeOf(info));
    }

    @ResolveField()
    async facetValues(
        @Parent() parent: FulltextSearchResult,
    ): Promise<Array<{ facetValue: FacetValue; count: number }>> {
        return parent.facetValues.filter(i => !i.facetValue.facet.isPrivate);
    }

    @ResolveField()
    async collections(
        @Parent() parent: FulltextSearchResult,
    ): Promise<Array<{ collection: Collection; count: number }>> {
        return parent.collections.filter(i => !i.collection.isPrivate);
    }
}

@Resolver('SearchResponse')
export class AdminFulltextSearchResolver implements BaseSearchResolver {
    constructor(
        private readonly fulltextSearchService: FulltextSearchService,
        private readonly searchJobBufferService: SearchJobBufferService,
    ) {}

    @Query()
    @Allow(Permission.ReadCatalog, Permission.ReadProduct)
    async search(
        @Ctx() ctx: RequestContext,
        @Args() args: QuerySearchArgs,
        @Info() info: GraphQLResolveInfo,
    ): Promise<FulltextSearchResult> {
        return this.fulltextSearchService.search(ctx, args.input, false, includeOf(info));
    }

    @ResolveField()
    async facetValues(
        @Parent() parent: FulltextSearchResult,
    ): Promise<Array<{ facetValue: FacetValue; count: number }>> {
        return parent.facetValues;
    }

    @ResolveField()
    async collections(
        @Parent() parent: FulltextSearchResult,
    ): Promise<Array<{ collection: Collection; count: number }>> {
        return parent.collections;
    }

    @Mutation()
    @Allow(Permission.UpdateCatalog, Permission.UpdateProduct)
    async reindex(@Ctx() ctx: RequestContext) {
        return this.fulltextSearchService.reindex(ctx);
    }

    @Query()
    @Allow(Permission.ReadCatalog, Permission.ReadProduct)
    async pendingSearchIndexUpdates(@Ctx() ctx: RequestContext): Promise<any> {
        if (ctx.isSellerContext) {
            throw new ForbiddenError();
        }
        return this.searchJobBufferService.getPendingSearchUpdates();
    }

    @Mutation()
    @Allow(Permission.UpdateCatalog, Permission.UpdateProduct)
    async runPendingSearchIndexUpdates(@Ctx() ctx: RequestContext): Promise<any> {
        if (ctx.isSellerContext) {
            throw new ForbiddenError();
        }
        // Intentionally not awaiting this method call
        void this.searchJobBufferService.runPendingSearchUpdates();
        return { success: true };
    }
}

/**
 * The parts of the search which the query selects, so that the one statement of the search
 * computes only those.
 */
function includeOf(info: GraphQLResolveInfo): SearchStrategyInclude {
    const selected = (field: string) => isFieldInSelection(info, field, []);
    return {
        items: selected('items'),
        totalItems: selected('totalItems'),
        facetValues: selected('facetValues'),
        collections: selected('collections'),
        prices: selected('prices'),
    };
}
