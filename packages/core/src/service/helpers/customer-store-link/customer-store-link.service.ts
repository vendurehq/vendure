import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { Permission } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { IsNull, Not } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { ForbiddenError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { Logger } from '../../../config/logger/vendure-logger';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { CustomerStore } from '../../../entity/customer-store/customer-store.entity';
import { Customer } from '../../../entity/customer/customer.entity';
import { EventBus } from '../../../event-bus/event-bus';
import { CustomerStoreEvent } from '../../../event-bus/events/customer-store-event';
import { OrderPlacedEvent } from '../../../event-bus/events/order-placed-event';
import { ChannelAssignmentService } from '../channel-assignment/channel-assignment.service';
import { getActivePoolId } from '../utils/pool-scope';

/**
 * @description
 * Links Customers to the Stores of their pool. See {@link CustomerStore}.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
export class CustomerStoreLinkService implements OnApplicationBootstrap {
    constructor(
        private configService: ConfigService,
        private connection: TransactionalConnection,
        private channelAssignmentService: ChannelAssignmentService,
        private eventBus: EventBus,
    ) {}

    onApplicationBootstrap() {
        // Placing an order in a Store links its Customer to the Store.
        // TODO(v4-channels P5-2): provisional: a link is made on creation, order placement and sign-in (unless the strategy declines), and grants Authenticated.
        this.eventBus.ofType(OrderPlacedEvent).subscribe(event => {
            const customerId = event.order.customerId ?? event.order.customer?.id;
            // TODO(v4-channels P3-2): link to the order's Store (order.storeId) once orders record it; the context's Store is the order's Channel under the shim.
            const storeId = event.ctx.store?.id;
            if (customerId != null && storeId != null) {
                this.linkToStore(event.ctx, customerId, storeId).catch((e: any) =>
                    Logger.error(
                        `Could not link Customer ${String(customerId)} to Store ${String(storeId)}: ${String(e?.message)}`,
                        undefined,
                        e?.stack,
                    ),
                );
            }
        });
    }

    /**
     * @description
     * Whether the Customer is linked to the Store.
     */
    isLinked(ctx: RequestContext, customerId: ID, storeId: ID): Promise<boolean> {
        return this.connection.getRepository(ctx, CustomerStore).exists({ where: { customerId, storeId } });
    }

    /**
     * @description
     * Links the Customer to the Store, by default the Store of the context. It does nothing when the
     * Customer is linked already, or when the context has no Store, as a global context in an
     * installation with several Stores.
     *
     * The caller makes sure that the Store is in the Customer's pool.
     */
    async linkToStore(ctx: RequestContext, customerId: ID, storeId: ID | undefined = ctx.store?.id) {
        if (storeId == null || (await this.isLinked(ctx, customerId, storeId))) {
            return;
        }
        // A link inserted by a concurrent request since the check above is kept. Both requests then
        // publish the event, which subscribers must tolerate.
        await this.channelAssignmentService.insertRows(ctx, Customer, customerId, [storeId]);
        await this.eventBus.publish(new CustomerStoreEvent(ctx, customerId, storeId, 'linked'));
    }

    /**
     * @description
     * Removes the link of the Customer to the Store. The Customer loses the `Authenticated`
     * permission there, and the Store's administrators no longer see it unless they may read the
     * whole pool.
     */
    async unlinkFromStore(ctx: RequestContext, customerId: ID, storeId: ID) {
        if (!(await this.isLinked(ctx, customerId, storeId))) {
            return;
        }
        await this.channelAssignmentService.deleteRows(ctx, Customer, customerId, [storeId]);
        await this.eventBus.publish(new CustomerStoreEvent(ctx, customerId, storeId, 'unlinked'));
    }

    /**
     * @description
     * Whether the active Store serves the Customer: it is linked to the Store, or the context is
     * global, which serves the whole pool.
     */
    async isServedByActiveStore(ctx: RequestContext, customerId: ID): Promise<boolean> {
        return ctx.isGlobal || (ctx.store != null && this.isLinked(ctx, customerId, ctx.store.id));
    }

    /**
     * @description
     * Whether the context may change or delete the Customer. A Customer's profile, addresses and
     * login are shared by every Store of its pool. So an administrator in a Store context may change
     * a Customer who is also linked to another Store only with the `UpdatePoolCustomers`
     * permission. A global context, and the Shop API, where Customers change their own account,
     * may.
     */
    async mayChangePoolCustomer(ctx: RequestContext, customerId: ID): Promise<boolean> {
        if (ctx.apiType !== 'admin' || ctx.isGlobal) {
            return true;
        }
        if (ctx.userHasPermissions([Permission.UpdatePoolCustomers])) {
            return true;
        }
        return !(await this.connection.getRepository(ctx, CustomerStore).exists({
            where: { customerId, storeId: Not(ctx.storeId) },
        }));
    }

    /**
     * @description
     * Throws a `ForbiddenError` unless {@link CustomerStoreLinkService.mayChangePoolCustomer}.
     */
    async assertMayChangePoolCustomer(ctx: RequestContext, customerId: ID): Promise<void> {
        if (!(await this.mayChangePoolCustomer(ctx, customerId))) {
            throw new ForbiddenError();
        }
    }

    /**
     * @description
     * Links the Customer of the active User to the active Store when it signs in, or makes an
     * authenticated request, there, unless the {@link CustomerStoreLinkStrategy} declines. Called
     * by the AuthGuard when a session's active Channel changes.
     *
     * A global context serves the whole pool, so it links nothing. `disableAuth` links without
     * asking the strategy.
     */
    async tryLinkToActiveStore(ctx: RequestContext): Promise<void> {
        const userId = ctx.activeUserId;
        if (!userId || ctx.store == null) {
            return;
        }
        // No Customer record (e.g. an Administrator) means there is nothing to link.
        const customer = await this.connection.getRepository(ctx, Customer).findOne({
            where: { user: { id: userId }, deletedAt: IsNull() },
        });
        if (customer) {
            await this.tryLinkCustomer(ctx, customer);
        }
    }

    /**
     * @description
     * Links the Customer to the active Store, unless the {@link CustomerStoreLinkStrategy}
     * declines. Used when a Customer signs in, and when a registered account is verified.
     *
     * A global context serves the whole pool, so it links nothing. `disableAuth` links without
     * asking the strategy.
     */
    async tryLinkCustomer(ctx: RequestContext, customer: Customer): Promise<void> {
        const storeId = ctx.store?.id;
        if (storeId == null) {
            return;
        }
        const { disableAuth, customerStoreLinkStrategy } = this.configService.authOptions;
        if (ctx.isGlobal && !disableAuth) {
            return;
        }
        // A Customer is never linked to a Store of another pool, whatever the strategy says. There
        // the session is a guest, and the same email address may belong to a different Customer.
        if (!idsAreEqual(customer.poolId, await getActivePoolId(ctx, this.connection))) {
            return;
        }
        if (await this.isLinked(ctx, customer.id, storeId)) {
            return;
        }
        if (disableAuth || (await customerStoreLinkStrategy.canLinkCustomerToStore(ctx, customer))) {
            await this.linkToStore(ctx, customer.id, storeId);
        }
    }
}
