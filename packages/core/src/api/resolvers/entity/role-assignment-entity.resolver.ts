import { Parent, ResolveField, Resolver } from '@nestjs/graphql';

import { EntityNotFoundError } from '../../../common/error/errors';
import { RoleAssignment } from '../../../entity/role-assignment/role-assignment.entity';
import { Role } from '../../../entity/role/role.entity';
import { User } from '../../../entity/user/user.entity';
import { EntityLoaderService } from '../../../service/helpers/entity-loader/entity-loader.service';
import { toGraphQLOwner } from '../../../service/helpers/scope/owner-scope';
import { getAssignmentScope } from '../../../service/helpers/scope/role-assignment-scope';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('RoleAssignment')
export class RoleAssignmentEntityResolver {
    constructor(private entityLoader: EntityLoaderService) {}

    @ResolveField()
    async user(@Ctx() ctx: RequestContext, @Parent() assignment: RoleAssignment): Promise<User> {
        if (assignment.user) {
            return assignment.user;
        }
        const user = await this.entityLoader.byId(ctx, User).load(assignment.userId);
        if (!user) {
            throw new EntityNotFoundError('User', assignment.userId);
        }
        return user;
    }

    @ResolveField()
    async role(@Ctx() ctx: RequestContext, @Parent() assignment: RoleAssignment): Promise<Role> {
        if (assignment.role) {
            return assignment.role;
        }
        const role = await this.entityLoader.byId(ctx, Role).load(assignment.roleId);
        if (!role) {
            throw new EntityNotFoundError('Role', assignment.roleId);
        }
        return role;
    }

    @ResolveField()
    scope(@Parent() assignment: RoleAssignment) {
        return toGraphQLOwner(getAssignmentScope(assignment));
    }
}
