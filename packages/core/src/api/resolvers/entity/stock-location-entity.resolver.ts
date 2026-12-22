import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { StockLocation } from '../../../entity/stock-location/stock-location.entity';
import { getOwnerOf, toGraphQLOwner } from '../../../service/helpers/scope/owner-scope';

@Resolver('StockLocation')
export class StockLocationAdminEntityResolver {
    @ResolveField()
    owner(@Parent() stockLocation: StockLocation) {
        return toGraphQLOwner(getOwnerOf(stockLocation));
    }
}
