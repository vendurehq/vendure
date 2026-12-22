import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { Role } from '../../../entity/role/role.entity';
import { getOwnerOf, toGraphQLOwner } from '../../../service/helpers/scope/owner-scope';

@Resolver('Role')
export class RoleEntityResolver {
    @ResolveField()
    owner(@Parent() role: Role) {
        return toGraphQLOwner(getOwnerOf(role));
    }
}
