import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { CurrentUser, CurrentUserChannel, Permission } from '@vendure/common/lib/generated-types';

import {
    UserSellerPermissions,
    UserStorePermissions,
} from '../../../config/session-cache/session-cache-strategy';
import { RolePermissionResolver } from '../../../service/helpers/role-permission-resolver/role-permission-resolver';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

/**
 * The `CurrentUser` which `me` and the login mutations return: its `scopes` are resolved with it,
 * and the deprecated `channels` here, only when the query selects them.
 */
export type CurrentUserWithScopes = Pick<CurrentUser, 'id' | 'identifier'> & {
    scopes: {
        global: Permission[];
        stores: UserStorePermissions[];
        sellers: UserSellerPermissions[];
    };
};

@Resolver('CurrentUser')
export class CurrentUserEntityResolver {
    constructor(private rolePermissionResolver: RolePermissionResolver) {}

    /**
     * The deprecated per-Channel list. A user with global permissions is listed on every Channel,
     * which reads every Channel, so this is expanded only when a query selects it. A `CurrentUser`
     * built without `scopes`, as by a plugin written before v4.0, keeps the `channels` it was
     * built with.
     */
    @ResolveField()
    async channels(
        @Ctx() ctx: RequestContext,
        @Parent() user: CurrentUserWithScopes & { channels?: CurrentUserChannel[] },
    ): Promise<CurrentUserChannel[]> {
        if (!user.scopes) {
            return user.channels ?? [];
        }
        const { global, stores, sellers } = user.scopes;
        return this.rolePermissionResolver.expandGlobalPermissions(
            {
                globalPermissions: global,
                storePermissions: stores,
                sellerPermissions: sellers,
            },
            ctx,
        );
    }
}
