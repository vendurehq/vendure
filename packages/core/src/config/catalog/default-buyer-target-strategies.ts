import { ID } from '@vendure/common/lib/shared-types';
import { IsNull } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { Injector } from '../../common/injector';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Customer } from '../../entity/customer/customer.entity';
import { CustomerGroup } from '../../entity/customer-group/customer-group.entity';
import { CustomerStore } from '../../entity/customer-store/customer-store.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';

import { BuyerTargetScope, BuyerTargetStrategy } from './buyer-target-strategy';
import { Buyer } from './product-variant-buyer-price-strategy';

/**
 * @description
 * Targets the Customer groups of the buyer's Customer.
 *
 * @docsCategory products & stock
 * @docsPage BuyerTargetStrategy
 * @since 4.0.0
 */
export class CustomerGroupBuyerTargetStrategy implements BuyerTargetStrategy {
    readonly type = 'customerGroup';
    readonly entityIds = true;
    private connection: TransactionalConnection;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
    }

    async getTargetIds(ctx: RequestContext, buyer: Buyer) {
        const customerId = await buyer.getCustomerId();
        if (customerId == null) {
            return [];
        }
        const groups = await this.connection
            .getRepository(ctx, CustomerGroup)
            .find({ where: { customers: { id: customerId } }, select: { id: true } });
        return groups.map(group => group.id);
    }

    // TODO(v4-channels P5-1): Customer groups have no CustomerPool yet, so any group is in reach of any Store.
    hasTarget(ctx: RequestContext, targetId: ID) {
        return this.connection.getRepository(ctx, CustomerGroup).exists({ where: { id: targetId } });
    }
}

/**
 * @description
 * Targets the buyer's Customer.
 *
 * @docsCategory products & stock
 * @docsPage BuyerTargetStrategy
 * @since 4.0.0
 */
export class CustomerBuyerTargetStrategy implements BuyerTargetStrategy {
    readonly type = 'customer';
    readonly entityIds = true;
    private connection: TransactionalConnection;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
    }

    async getTargetIds(_ctx: RequestContext, buyer: Buyer) {
        const customerId = await buyer.getCustomerId();
        return customerId == null ? [] : [customerId];
    }

    async hasTarget(ctx: RequestContext, targetId: ID, { storeId, sellerId }: BuyerTargetScope) {
        // TODO(v4-channels P6-1): a Seller reaches the customers of the Stores it sells in, which nothing records yet.
        if (sellerId != null) {
            return false;
        }
        if (storeId == null) {
            return this.connection
                .getRepository(ctx, Customer)
                .exists({ where: { id: targetId, deletedAt: IsNull() } });
        }
        // TODO(v4-channels P5-1): a customer is in reach of the Stores which share its pool; until then, of the Stores it is linked to.
        return this.connection.getRepository(ctx, CustomerStore).exists({
            where: { customerId: targetId, storeId, customer: { deletedAt: IsNull() } },
        });
    }
}

/**
 * @description
 * Targets the SalesChannel of the request, such as a point of sale.
 *
 * @docsCategory products & stock
 * @docsPage BuyerTargetStrategy
 * @since 4.0.0
 */
export class SalesChannelBuyerTargetStrategy implements BuyerTargetStrategy {
    readonly type = 'salesChannel';
    readonly entityIds = true;
    private connection: TransactionalConnection;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
    }

    getTargetIds(ctx: RequestContext) {
        return ctx.salesChannel ? [ctx.salesChannel.id] : [];
    }

    hasTarget(ctx: RequestContext, targetId: ID, { storeId, sellerId }: BuyerTargetScope) {
        // TODO(v4-channels P6-1): a Seller reaches the SalesChannels of the Stores it sells in, which nothing records yet.
        if (sellerId != null) {
            return false;
        }
        return this.connection
            .getRepository(ctx, SalesChannel)
            .exists({ where: { id: targetId, ...(storeId == null ? {} : { storeId }) } });
    }
}

/**
 * @description
 * The built-in {@link BuyerTargetStrategy}s.
 *
 * @docsCategory products & stock
 * @docsPage BuyerTargetStrategy
 * @since 4.0.0
 */
export const defaultBuyerTargetStrategies: BuyerTargetStrategy[] = [
    new CustomerGroupBuyerTargetStrategy(),
    new CustomerBuyerTargetStrategy(),
    new SalesChannelBuyerTargetStrategy(),
];
