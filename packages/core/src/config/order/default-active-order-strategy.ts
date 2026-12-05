import { RequestContext } from '../../api/common/request-context';
import { InternalServerError } from '../../common/error/errors';
import { Injector } from '../../common/injector';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Order } from '../../entity/order/order.entity';

import { ActiveOrderStrategy } from './active-order-strategy';

/**
 * @description
 * The default {@link ActiveOrderStrategy}, which uses the current {@link Session} to determine
 * the active Order, and requires no additional input in the Shop API since it is based on the
 * session which is part of the RequestContext.
 *
 * There is one active Order per Store. The Session's Order is used only when it belongs to the
 * Store of the request. Otherwise the active Order of the logged-in Customer in that Store is
 * used, or none.
 *
 * @since 1.9.0
 * @docsCategory orders
 */
export class DefaultActiveOrderStrategy implements ActiveOrderStrategy {
    private connection: TransactionalConnection;
    private orderService: import('../../service/services/order.service').OrderService;
    private sessionService: import('../../service/services/session.service').SessionService;

    name: 'default-active-order-strategy';

    async init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        // Lazy import these dependencies to avoid a circular dependency issue in NestJS.
        const { OrderService } = await import('../../service/services/order.service.js');
        const { SessionService } = await import('../../service/services/session.service.js');
        this.orderService = injector.get(OrderService);
        this.sessionService = injector.get(SessionService);
    }

    createActiveOrder(ctx: RequestContext) {
        return this.orderService.create(ctx, ctx.activeUserId);
    }

    async determineActiveOrder(ctx: RequestContext) {
        if (!ctx.session) {
            throw new InternalServerError('error.no-active-session');
        }
        // The active Order belongs to a Store: the Session's Order counts only in its own Store,
        // whichever SalesChannel of the Store the request comes through
        // TODO(v4-channels P6-6): provisional: a Session's Order of another Store is not used, so an anonymous Session starts a new cart there.
        let order =
            ctx.session.activeOrderId && ctx.store
                ? await this.connection.getRepository(ctx, Order).findOne({
                      where: { id: ctx.session.activeOrderId, storeId: ctx.store.id },
                      loadEagerRelations: false,
                  })
                : undefined;
        if (order && order.active === false) {
            // edge case where an inactive order may not have been
            // removed from the session, i.e. the regular process was interrupted
            await this.sessionService.unsetActiveOrder(ctx, ctx.session);
            order = undefined;
        }
        if (!order) {
            if (ctx.activeUserId) {
                order = await this.orderService.getActiveOrderForUser(ctx, ctx.activeUserId);
            }
        }
        return order || undefined;
    }
}
