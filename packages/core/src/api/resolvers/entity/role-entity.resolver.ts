import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { Role } from '../../../entity/role/role.entity';
import { toOwnerResult } from '../../../service/helpers/utils/owner-scope';

@Resolver('Role')
export class RoleEntityResolver {
    @ResolveField()
    owner(@Parent() role: Role) {
        return toOwnerResult(role);
    }
}
