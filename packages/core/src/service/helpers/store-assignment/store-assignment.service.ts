import { Injectable } from '@nestjs/common';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { EntityNotFoundError, InternalServerError } from '../../../common/error/errors';
import { ChannelAware, StoreAware } from '../../../common/types/common-types';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { VendureEntity } from '../../../entity/base/base.entity';
import { Store } from '../../../entity/store/store.entity';
import { EventBus } from '../../../event-bus/event-bus';
import { StoreAssignmentEvent } from '../../../event-bus/events/store-assignment-event';
import { ChannelService } from '../../services/channel.service';
import { getStoreScope } from '../utils/store-scope';

/**
 * @description
 * Assigns entities to Stores and removes them, for {@link StoreAware} entities and for Product and
 * Collection, whose `channels` relation is keyed by Store while Channel still exists. Each change
 * publishes a {@link StoreAssignmentEvent} with the Stores whose assignment changed.
 *
 * A {@link StoreRecord} belongs to one Store and is not assigned, so these methods throw for one.
 *
 * To assign Products and Collections, prefer `ProductService` and `CollectionService`. They also
 * publish the {@link ProductStoreEvent} or {@link CollectionStoreEvent}, which the search index
 * listens for.
 *
 * Like `ChannelService.assignToChannels()`, these methods do not check permissions: the API's
 * permission guards check the users.
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
@Injectable()
export class StoreAssignmentService {
    constructor(
        private readonly connection: TransactionalConnection,
        private readonly channelService: ChannelService,
        private readonly eventBus: EventBus,
    ) {}

    /**
     * @description
     * Adds the given Store, by default the Store of the context, to the `stores` of a new entity.
     * It does not save the entity: the assignment is written when the entity is saved, and the
     * entity's created event reports it, so no {@link StoreAssignmentEvent} is published.
     *
     * Unlike `ChannelService.assignToCurrentChannel()`, it does not add a default Store, since there
     * is none. In a global context without a Store, pass the Store.
     */
    assignToStore<T extends StoreAware & VendureEntity>(
        ctx: RequestContext,
        entity: T,
        storeId: ID = ctx.storeId,
    ): T {
        const stores = entity.stores ?? [];
        if (!stores.some(store => idsAreEqual(store.id, storeId))) {
            entity.stores = [...stores, { id: storeId } as Store];
        }
        return entity;
    }

    /**
     * @description
     * Assigns the entity to the given Stores and saves the assignment. Stores the entity is already
     * assigned to are left as they are. Throws an {@link EntityNotFoundError} if the entity or one
     * of the Stores does not exist.
     */
    async assignToStores<T extends VendureEntity>(
        ctx: RequestContext,
        entityType: Type<T>,
        entityId: ID,
        storeIds: ID[],
    ): Promise<T> {
        if (this.getAssignableScope(entityType) === 'storeAssignment') {
            // Each Store has the id of the Channel it mirrors. ChannelService publishes the event.
            return this.channelService.assignToChannels(
                ctx,
                entityType as Type<T & ChannelAware>,
                entityId,
                storeIds,
            );
        }
        const entity = await this.connection.getEntityOrThrow(ctx, entityType, entityId, {
            loadEagerRelations: false,
        });
        const assignedIds = await this.getAssignedStoreIds(ctx, entityType, entityId);
        const newIds = unique(storeIds).filter(
            id => !assignedIds.some(assigned => idsAreEqual(assigned, id)),
        );
        if (!newIds.length) {
            return entity;
        }
        await this.assertStoresExist(ctx, newIds);
        await this.connection
            .getRepository(ctx, entityType)
            .createQueryBuilder()
            .relation('stores')
            .of(entityId)
            .add(newIds);
        await this.eventBus.publish(new StoreAssignmentEvent(ctx, entity, entityType, newIds, 'assigned'));
        return entity;
    }

    /**
     * @description
     * Removes the entity from the given Stores and saves the change. Stores the entity is not
     * assigned to are ignored. Returns `undefined` if the entity does not exist, or if it was in
     * none of the Stores.
     */
    async removeFromStores<T extends VendureEntity>(
        ctx: RequestContext,
        entityType: Type<T>,
        entityId: ID,
        storeIds: ID[],
    ): Promise<T | undefined> {
        if (this.getAssignableScope(entityType) === 'storeAssignment') {
            return this.channelService.removeFromChannels(
                ctx,
                entityType as Type<T & ChannelAware>,
                entityId,
                storeIds,
            );
        }
        const entity = await this.connection.getRepository(ctx, entityType).findOne({
            where: { id: entityId } as any,
            loadEagerRelations: false,
        });
        if (!entity) {
            return;
        }
        const assignedIds = await this.getAssignedStoreIds(ctx, entityType, entityId);
        const removedIds = assignedIds.filter(assigned => storeIds.some(id => idsAreEqual(assigned, id)));
        if (!removedIds.length) {
            return;
        }
        await this.connection
            .getRepository(ctx, entityType)
            .createQueryBuilder()
            .relation('stores')
            .of(entityId)
            .remove(removedIds);
        await this.eventBus.publish(new StoreAssignmentEvent(ctx, entity, entityType, removedIds, 'removed'));
        return entity;
    }

    private getAssignableScope(entityType: Type<any>) {
        const scope = getStoreScope(this.connection.rawConnection.getMetadata(entityType));
        if (scope === 'storeAware' || scope === 'storeAssignment') {
            return scope;
        }
        throw new InternalServerError(
            scope === 'storeRecord'
                ? `${entityType.name} is a StoreRecord, which belongs to one Store and is not assigned to Stores`
                : `${entityType.name} is not StoreAware`,
        );
    }

    private async getAssignedStoreIds(
        ctx: RequestContext,
        entityType: Type<any>,
        entityId: ID,
    ): Promise<ID[]> {
        const stores = await this.connection
            .getRepository(ctx, entityType)
            .createQueryBuilder()
            .relation('stores')
            .of(entityId)
            .loadMany<Store>();
        return stores.map(store => store.id);
    }

    private async assertStoresExist(ctx: RequestContext, storeIds: ID[]) {
        const found = await this.connection.getRepository(ctx, Store).find({
            where: { id: In(storeIds) },
            select: { id: true },
        });
        const missing = storeIds.find(id => !found.some(store => idsAreEqual(store.id, id)));
        if (missing != null) {
            throw new EntityNotFoundError('Store', missing);
        }
    }
}
