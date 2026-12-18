import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { Promotion } from '../../../entity/promotion/promotion.entity';
import { toOwnerResult } from '../../../service/helpers/utils/owner-scope';

@Resolver('Promotion')
export class PromotionAdminEntityResolver {
    @ResolveField()
    owner(@Parent() promotion: Promotion) {
        return toOwnerResult(promotion);
    }
}
