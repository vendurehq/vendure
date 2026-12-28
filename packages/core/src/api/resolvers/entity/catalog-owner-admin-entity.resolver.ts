import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { StoreListingStatus } from '@vendure/common/lib/generated-types';

import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { CacheKey } from '../../../common/constants';
import { Asset } from '../../../entity/asset/asset.entity';
import { Collection } from '../../../entity/collection/collection.entity';
import { Facet } from '../../../entity/facet/facet.entity';
import { getOwnerOf, toGraphQLOwner } from '../../../service/helpers/scope/owner-scope';
import { StoreAssignmentService } from '../../../service/helpers/store-assignment/store-assignment.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

import { resolveStoreListingStatus } from './store-membership-fields';

@Resolver('Collection')
export class CollectionAdminEntityResolver {
    constructor(
        private storeAssignmentService: StoreAssignmentService,
        private requestContextCache: RequestContextCacheService,
    ) {}

    @ResolveField()
    owner(@Parent() collection: Collection) {
        return toGraphQLOwner(getOwnerOf(collection));
    }

    @ResolveField()
    storeListingStatus(
        @Ctx() ctx: RequestContext,
        @Parent() collection: Collection,
    ): Promise<StoreListingStatus | null> {
        return resolveStoreListingStatus(
            ctx,
            this.requestContextCache,
            this.storeAssignmentService,
            Collection,
            CacheKey.CollectionStoreListingStatusLoader,
            collection,
        );
    }
}

@Resolver('Facet')
export class FacetAdminEntityResolver {
    @ResolveField()
    owner(@Parent() facet: Facet) {
        return toGraphQLOwner(getOwnerOf(facet));
    }
}

@Resolver('Asset')
export class AssetAdminEntityResolver {
    @ResolveField()
    owner(@Parent() asset: Asset) {
        return toGraphQLOwner(getOwnerOf(asset));
    }
}
