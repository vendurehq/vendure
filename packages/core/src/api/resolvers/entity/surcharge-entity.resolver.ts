import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { SurchargeSource } from '../../../common/order-pricing/order-price-snapshot-types';
import { Surcharge } from '../../../entity/surcharge/surcharge.entity';

@Resolver('Surcharge')
export class SurchargeEntityResolver {
    /**
     * A Surcharge stored before v4 has no source, and counts as `intent`.
     */
    @ResolveField()
    source(@Parent() surcharge: Surcharge): SurchargeSource {
        return surcharge.source ?? 'intent';
    }
}
