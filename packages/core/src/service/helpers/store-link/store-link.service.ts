import { Injectable } from '@nestjs/common';
import { ID, Type } from '@vendure/common/lib/shared-types';
import type { StoreLink } from '../../../entity/store-link/store-link.entity';

import { RequestContext } from '../../../api/common/request-context';
import { EntityNotFoundError, InternalServerError, UserInputError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Store } from '../../../entity/store/store.entity';
import { EventBus } from '../../../event-bus/event-bus';
import { StoreLinkEvent } from '../../../event-bus/events/store-link-event';
import { ChannelAssignmentService } from '../channel-assignment/channel-assignment.service';
import { isPoolScoped } from '../utils/pool-scope';

import { getStoreLinkOptions } from './store-link-visibility';

/**
 * @description
 * Links {@link PoolScoped} roots to the Stores of their pool, through a {@link StoreLink}
 * subclass. For Customers use the {@link CustomerStoreLinkService}, which also applies the
 * {@link CustomerStoreLinkStrategy} and publishes the {@link CustomerStoreEvent}.
 *
 * Like `StoreAssignmentService`, these methods do not check permissions.
 *
 * Subscribers of the {@link StoreLinkEvent} must tolerate a repeated event: two concurrent
 * requests which link, or unlink, the same root and Store both publish it.
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
@Injectable()
export class StoreLinkService {
    constructor(
        private connection: TransactionalConnection,
        private channelAssignmentService: ChannelAssignmentService,
        private eventBus: EventBus,
    ) {}

    /**
     * @description
     * Whether the root is linked to the Store, by default the Store of the context.
     */
    async isLinked(
        ctx: RequestContext,
        linkEntity: Type<StoreLink>,
        rootId: ID,
        storeId: ID | undefined = ctx.store?.id,
    ): Promise<boolean> {
        if (storeId == null) {
            return false;
        }
        const { entityProperty } = getStoreLinkOptions(linkEntity);
        return this.connection
            .getRepository(ctx, linkEntity)
            .exists({ where: { [`${entityProperty}Id`]: rootId, storeId } });
    }

    /**
     * @description
     * Links the root to the Store, by default the Store of the context, and publishes a
     * {@link StoreLinkEvent}. It does nothing when the root is linked already, or when no Store is
     * given and the context has none. Throws a `UserInputError` when the Store is in another pool
     * than the root.
     *
     * Of two concurrent requests which link the same root and Store, one row is written and both
     * publish the event.
     */
    async linkToStore(
        ctx: RequestContext,
        linkEntity: Type<StoreLink>,
        rootId: ID,
        storeId: ID | undefined = ctx.store?.id,
    ): Promise<void> {
        if (storeId == null || (await this.isLinked(ctx, linkEntity, rootId, storeId))) {
            return;
        }
        await this.assertSamePool(ctx, this.getRootType(linkEntity), rootId, storeId);
        await this.insertLink(ctx, linkEntity, rootId, storeId);
        await this.eventBus.publish(new StoreLinkEvent(ctx, linkEntity, rootId, storeId, 'linked'));
    }

    /**
     * @description
     * Removes the link of the root to the Store, by default the Store of the context, and publishes
     * a {@link StoreLinkEvent}. It does nothing when there is no such link.
     */
    async unlinkFromStore(
        ctx: RequestContext,
        linkEntity: Type<StoreLink>,
        rootId: ID,
        storeId: ID | undefined = ctx.store?.id,
    ): Promise<void> {
        if (storeId == null || !(await this.isLinked(ctx, linkEntity, rootId, storeId))) {
            return;
        }
        await this.deleteLink(ctx, linkEntity, rootId, storeId);
        await this.eventBus.publish(new StoreLinkEvent(ctx, linkEntity, rootId, storeId, 'unlinked'));
    }

    /**
     * Writes the link row, keeping one which exists. It checks no pool and publishes no event:
     * the caller does.
     *
     * @internal
     */
    async insertLink(ctx: RequestContext, linkEntity: Type<StoreLink>, rootId: ID, storeId: ID) {
        await this.channelAssignmentService.insertRows(ctx, this.getRootType(linkEntity), rootId, [storeId]);
    }

    /**
     * Deletes the link row. It publishes no event: the caller does.
     *
     * @internal
     */
    async deleteLink(ctx: RequestContext, linkEntity: Type<StoreLink>, rootId: ID, storeId: ID) {
        await this.channelAssignmentService.deleteRows(ctx, this.getRootType(linkEntity), rootId, [storeId]);
    }

    private getRootType(linkEntity: Type<StoreLink>): Type<any> {
        return (getStoreLinkOptions(linkEntity).entity as () => Type<any>)();
    }

    /**
     * Throws a `UserInputError` when the Store is in another pool than the root.
     *
     * @internal
     */
    async assertSamePool(ctx: RequestContext, root: Type<any>, rootId: ID, storeId: ID) {
        if (!isPoolScoped(this.connection.rawConnection.getMetadata(root))) {
            throw new InternalServerError(`${root.name} is not PoolScoped`);
        }
        const entity = await this.connection.getRepository(ctx, root).findOne({ where: { id: rootId } });
        if (!entity) {
            throw new EntityNotFoundError(root.name, rootId);
        }
        const store = await this.connection.getEntityOrThrow(ctx, Store, storeId);
        if (!idsAreEqual(entity.poolId, store.poolId)) {
            throw new UserInputError('error.store-link-other-pool');
        }
    }
}
