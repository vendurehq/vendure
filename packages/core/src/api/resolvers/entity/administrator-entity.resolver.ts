import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { AdministratorInviteStatus } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Administrator } from '../../../entity/administrator/administrator.entity';
import { User } from '../../../entity/user/user.entity';
import { AdministratorService } from '../../../service/services/administrator.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

/**
 * The value of the `Administrator.invite` field. `invitedBy` is resolved by
 * {@link AdministratorInviteEntityResolver}, only when a client asks for it.
 */
interface AdministratorInviteValue {
    status: AdministratorInviteStatus;
    invitedAt: Date;
    expiresAt: Date;
    invitedById: ID | null;
}

@Resolver('Administrator')
export class AdministratorEntityResolver {
    constructor(
        private connection: TransactionalConnection,
        private administratorService: AdministratorService,
    ) {}

    @ResolveField()
    async user(@Ctx() ctx: RequestContext, @Parent() administrator: Administrator): Promise<User> {
        if (administrator.user) {
            return administrator.user;
        }
        const { user } = await this.connection.getEntityOrThrow(ctx, Administrator, administrator.id, {
            relations: {
                user: { roles: true },
            },
        });
        return user;
    }

    @ResolveField()
    invite(@Parent() administrator: Administrator): AdministratorInviteValue | null {
        const inviteState = this.administratorService.getInviteState(administrator);
        if (!inviteState) {
            return null;
        }
        return { ...inviteState, invitedById: administrator.invitedById ?? null };
    }
}

@Resolver('AdministratorInvite')
export class AdministratorInviteEntityResolver {
    constructor(private readonly administratorService: AdministratorService) {}

    /**
     * Read through `AdministratorService.findOne()`, so that an Administrator the active user may not
     * see resolves to `null` here as well.
     */
    @ResolveField()
    async invitedBy(
        @Ctx() ctx: RequestContext,
        @Parent() invite: AdministratorInviteValue,
    ): Promise<Administrator | null> {
        if (invite.invitedById == null) {
            return null;
        }
        return (await this.administratorService.findOne(ctx, invite.invitedById)) ?? null;
    }
}
