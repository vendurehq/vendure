import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { SurchargeSource } from '@vendure/common/lib/generated-types';

import { Surcharge } from '../../../entity/surcharge/surcharge.entity';

@Resolver('Surcharge')
export class SurchargeEntityResolver {
    /**
     * A Surcharge stored before v4 has no source, and counts as `INTENT`.
     */
    @ResolveField()
    source(@Parent() surcharge: Surcharge): SurchargeSource {
        return surcharge.source ?? SurchargeSource.INTENT;
    }
}
