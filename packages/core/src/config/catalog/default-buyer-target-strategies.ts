import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In, IsNull } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { Injector } from '../../common/injector';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { CustomerGroup } from '../../entity/customer-group/customer-group.entity';
import { CustomerStore } from '../../entity/customer-store/customer-store.entity';
import { Customer } from '../../entity/customer/customer.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../entity/store/store.entity';
import { getStoreIdsInReach } from '../../service/helpers/seller-access/seller-store-ids';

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
    private cache: RequestContextCacheService;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        this.cache = injector.get(RequestContextCacheService);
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

    async hasTarget(ctx: RequestContext, targetId: ID, { storeId, sellerId }: BuyerTargetScope) {
        const storeIds = await getStoreIdsInReach(ctx, this.connection, this.cache, { storeId, sellerId });
        if (storeIds?.length === 0) {
            return false;
        }
        if (!storeIds) {
            return this.connection.getRepository(ctx, CustomerGroup).exists({ where: { id: targetId } });
        }
        const stores = await this.connection.getRepository(ctx, Store).find({
            where: { id: In(storeIds) },
            select: { poolId: true },
        });
        const poolIds = unique(stores.map(store => store.poolId));
        if (!poolIds.length) {
            return false;
        }
        return this.connection
            .getRepository(ctx, CustomerGroup)
            .exists({ where: { id: targetId, poolId: In(poolIds) } });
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
    private cache: RequestContextCacheService;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        this.cache = injector.get(RequestContextCacheService);
    }

    async getTargetIds(_ctx: RequestContext, buyer: Buyer) {
        const customerId = await buyer.getCustomerId();
        return customerId == null ? [] : [customerId];
    }

    async hasTarget(ctx: RequestContext, targetId: ID, { storeId, sellerId }: BuyerTargetScope) {
        const storeIds = await getStoreIdsInReach(ctx, this.connection, this.cache, { storeId, sellerId });
        if (storeIds?.length === 0) {
            return false;
        }
        if (!storeIds) {
            return this.connection
                .getRepository(ctx, Customer)
                .exists({ where: { id: targetId, deletedAt: IsNull() } });
        }
        // TODO(v4-channels P5-1): a customer is in reach of the Stores which share its pool; until then, of the Stores it is linked to.
        return this.connection.getRepository(ctx, CustomerStore).exists({
            where: { customerId: targetId, storeId: In(storeIds), customer: { deletedAt: IsNull() } },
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
    private cache: RequestContextCacheService;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        this.cache = injector.get(RequestContextCacheService);
    }

    getTargetIds(ctx: RequestContext) {
        return ctx.salesChannel ? [ctx.salesChannel.id] : [];
    }

    async hasTarget(ctx: RequestContext, targetId: ID, { storeId, sellerId }: BuyerTargetScope) {
        const storeIds = await getStoreIdsInReach(ctx, this.connection, this.cache, { storeId, sellerId });
        if (storeIds?.length === 0) {
            return false;
        }
        return this.connection
            .getRepository(ctx, SalesChannel)
            .exists({ where: { id: targetId, ...(storeIds ? { storeId: In(storeIds) } : {}) } });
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
