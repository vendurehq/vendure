import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { Asset } from '../../../entity/asset/asset.entity';
import { Collection } from '../../../entity/collection/collection.entity';
import { Facet } from '../../../entity/facet/facet.entity';
import { toOwnerResult } from '../../../service/helpers/utils/owner-scope';

@Resolver('Collection')
export class CollectionAdminEntityResolver {
    @ResolveField()
    owner(@Parent() collection: Collection) {
        return toOwnerResult(collection);
    }
}

@Resolver('Facet')
export class FacetAdminEntityResolver {
    @ResolveField()
    owner(@Parent() facet: Facet) {
        return toOwnerResult(facet);
    }
}

@Resolver('Asset')
export class AssetAdminEntityResolver {
    @ResolveField()
    owner(@Parent() asset: Asset) {
        return toOwnerResult(asset);
    }
}
