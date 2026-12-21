import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { Promotion } from '../../../entity/promotion/promotion.entity';
import { getOwnerOf, toGraphQLOwner } from '../../../service/helpers/utils/owner-scope';

@Resolver('Promotion')
export class PromotionAdminEntityResolver {
    @ResolveField()
    owner(@Parent() promotion: Promotion) {
        return toGraphQLOwner(getOwnerOf(promotion));
    }
}
