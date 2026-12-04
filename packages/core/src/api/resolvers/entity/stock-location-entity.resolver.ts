import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { StockLocation } from '../../../entity/stock-location/stock-location.entity';
import { toOwnerResult } from '../../../service/helpers/utils/owner-scope';

@Resolver('StockLocation')
export class StockLocationAdminEntityResolver {
    @ResolveField()
    owner(@Parent() stockLocation: StockLocation) {
        return toOwnerResult(stockLocation);
    }
}
