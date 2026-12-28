import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { ShippingMethod } from '../../../entity/shipping-method/shipping-method.entity';
import { getOwnerOf, toGraphQLOwner } from '../../../service/helpers/scope/owner-scope';

@Resolver('ShippingMethod')
export class ShippingMethodAdminEntityResolver {
    @ResolveField()
    owner(@Parent() shippingMethod: ShippingMethod) {
        return toGraphQLOwner(getOwnerOf(shippingMethod));
    }
}
