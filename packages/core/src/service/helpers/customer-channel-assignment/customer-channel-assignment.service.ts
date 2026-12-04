import { Injectable } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Customer } from '../../../entity/customer/customer.entity';
import { ChannelService } from '../../services/channel.service';
import { CustomerService } from '../../services/customer.service';
import { getActivePoolId } from '../utils/pool-scope';

/**
 * @description
 * Handles the assignment of a signed-in Customer to the active Channel.
 *
 * @docsCategory services
 */
@Injectable()
export class CustomerChannelAssignmentService {
    constructor(
        private configService: ConfigService,
        private customerService: CustomerService,
        private channelService: ChannelService,
        private connection: TransactionalConnection,
    ) {}

    /**
     * @description
     * Assigns the active Customer to the active Channel where appropriate. Declining an
     * assignment does not itself block the request, but since customer permissions are
     * derived from channel membership, a Customer the strategy declines to assign holds no
     * `Authenticated` permission on that Channel. Operations gated on
     * `Permission.Authenticated` (the `me` query) fail with a `ForbiddenError`. Operations
     * gated on `Permission.Owner` (`activeCustomer`, `activeOrder`, the checkout mutations)
     * still run but treat the session as a guest on that Channel. Public operations are
     * unaffected. See {@link CustomerChannelAssignmentStrategy} for the full contract.
     */
    async tryAssignToActiveChannel(ctx: RequestContext): Promise<void> {
        const userId = ctx.activeUserId;
        if (!userId) {
            return;
        }
        const { disableAuth, customerChannelAssignmentStrategy } = this.configService.authOptions;

        // The default Channel and disableAuth dev mode always assign and never consult the strategy.
        // TODO(v4-channels P5-2): every Customer is a member of the default Channel; the CustomerStore link replaces that superset with ctx.isGlobal.
        const defaultChannel = await this.channelService.getDefaultChannel(ctx);
        const isGated = !disableAuth && !idsAreEqual(ctx.channelId, defaultChannel.id);

        if (isGated) {
            const member = await this.customerService.findOneByUserId(ctx, userId, true);
            if (member) {
                return;
            }
        }

        // No Customer record (e.g. an Administrator) means there is nothing to assign.
        const customer = await this.customerService.findOneByUserId(ctx, userId, false);
        if (!customer) {
            return;
        }
        // A Customer never joins a Channel whose Store is in another pool, whatever the strategy
        // says. There the session is a guest, and the same email address may belong to a
        // different Customer. This applies to the default Channel too.
        if (!idsAreEqual(customer.poolId, await getActivePoolId(ctx, this.connection))) {
            return;
        }

        const canAssign =
            !isGated ||
            (await customerChannelAssignmentStrategy.canAssignCustomerToChannel(
                ctx,
                customer,
                // TODO(v4-channels P5-2): assigning a Customer to the active Channel becomes a CustomerStore link to ctx.storeId inside ctx.pool.
                ctx.channelId,
            ));
        if (canAssign) {
            await this.assignToActiveChannel(ctx, customer.id);
        }
    }

    private async assignToActiveChannel(ctx: RequestContext, customerId: ID): Promise<void> {
        try {
            // TODO(v4-channels P5-2): assigning a Customer to the active Channel becomes a CustomerStore link to ctx.storeId inside ctx.pool.
            await this.channelService.assignToChannels(ctx, Customer, customerId, [ctx.channelId]);
        } catch (e: any) {
            // Two requests for the same Customer can reach this at once and both try to add the same
            // Channel. If the database rejects ours as a duplicate, the other one already did the
            // work, so let it pass. Any other failure is real and should surface.
            // See https://github.com/vendurehq/vendure/issues/834
            const isDuplicateError =
                e.code === 'ER_DUP_ENTRY' /* MySQL/MariaDB */ || e.code === '23505'; /* Postgres */
            if (!isDuplicateError) {
                throw e;
            }
        }
    }
}
