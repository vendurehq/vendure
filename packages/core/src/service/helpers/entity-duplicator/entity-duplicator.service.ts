import { Injectable } from '@nestjs/common';
import {
    DuplicateEntityInput,
    DuplicateEntityResult,
    EntityDuplicatorDefinition,
} from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { EntityNotFoundError } from '../../../common/error/errors';
import { DuplicateEntityError } from '../../../common/error/generated-graphql-admin-errors';
import { ConfigService } from '../../../config/config.service';
import { Logger } from '../../../config/logger/vendure-logger';
import { applyOwnerFilter } from '../../../connection/owner-filter';
import { readsSellerRowsOnly, restrictToSellerRows } from '../../../connection/seller-read-scope';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { ChannelAssignmentService } from '../channel-assignment/channel-assignment.service';
import { ConfigArgService } from '../config-arg/config-arg.service';
import { getRelationTargetScope } from '../custom-field-relation/relation-target-scope';
import { isCatalogEntityReadable, isCatalogEntityReadByOwner } from '../utils/catalog-read-by-owner';
import { isChannelAwareMetadata } from '../utils/is-channel-aware-metadata';
import { assertOrderIsVisible } from '../utils/order-utils';
import { getCatalogStoreIdOfRead, getReadableOwners } from '../utils/owner-scope';
import { getReadStoreId, getStoreScope } from '../utils/store-scope';
import { restrictToStoreStockLocations } from '../utils/store-stock-locations';

/**
 * @description
 * This service is used to duplicate entities using one of the configured
 * {@link EntityDuplicator} functions.
 *
 * @docsCategory service-helpers
 * @since 2.2.0
 */
@Injectable()
export class EntityDuplicatorService {
    constructor(
        private configService: ConfigService,
        private configArgService: ConfigArgService,
        private connection: TransactionalConnection,
        private channelAssignmentService: ChannelAssignmentService,
    ) {}

    /**
     * @description
     * Returns all configured {@link EntityDuplicator} definitions.
     */
    getEntityDuplicators(ctx: RequestContext): EntityDuplicatorDefinition[] {
        return this.configArgService.getDefinitions('EntityDuplicator').map(x => ({
            ...x.toGraphQlType(ctx),
            __typename: 'EntityDuplicatorDefinition',
            forEntities: x.forEntities,
            requiresPermission: x.requiresPermission,
        }));
    }

    /**
     * @description
     * Duplicates an entity using the specified {@link EntityDuplicator}. The duplication is performed
     * within a transaction, so if an error occurs, the transaction will be rolled back.
     */
    async duplicateEntity(ctx: RequestContext, input: DuplicateEntityInput): Promise<DuplicateEntityResult> {
        const duplicator = this.configService.entityOptions.entityDuplicators.find(
            s => s.forEntities.includes(input.entityName) && s.code === input.duplicatorInput.code,
        );
        if (!duplicator) {
            return new DuplicateEntityError({
                duplicationError: ctx.translate(`message.entity-duplication-no-strategy-found`, {
                    entityName: input.entityName,
                    code: input.duplicatorInput.code,
                }),
            });
        }

        // Check permissions
        if (
            duplicator.requiresPermission.length === 0 ||
            !ctx.userHasPermissions(duplicator.requiresPermission)
        ) {
            return new DuplicateEntityError({
                duplicationError: ctx.translate(`message.entity-duplication-no-permission`),
            });
        }

        const parsedInput = this.configArgService.parseInput('EntityDuplicator', input.duplicatorInput);

        return await this.connection.withTransaction(ctx, async innerCtx => {
            try {
                await this.assertSourceEntityIsInScope(innerCtx, input.entityName, input.entityId);
                const newEntity = await duplicator.duplicate({
                    ctx: innerCtx,
                    entityName: input.entityName,
                    id: input.entityId,
                    args: parsedInput.args,
                });
                return { newEntityId: newEntity.id };
            } catch (e: any) {
                await this.connection.rollBackTransaction(innerCtx);
                Logger.error(e.message, undefined, e.stack);
                return new DuplicateEntityError({
                    duplicationError: e.message ?? e.toString(),
                });
            }
        });
    }

    /**
     * If the entity being duplicated is StoreAware or a Store record, then the source entity must be
     * in the active Store, except in a global admin context. A catalog entity which is read by owner,
     * such as a Facet, must be readable in the context. A Product or Collection must be in the
     * catalog of the Store the context reads, and another ChannelAware entity in that Store. An
     * Order must be visible (see `assertOrderIsVisible()`), and a Promotion, ShippingMethod,
     * PaymentMethod or other Owned entity readable by owner. A Seller context reads its own rows
     * only. Without this check, a scoped Administrator could copy
     * an entity they have no access to. The built-in duplicators also scope their own lookups, but
     * a custom duplicator cannot be relied on to do so.
     */
    private async assertSourceEntityIsInScope(ctx: RequestContext, entityName: string, id: ID) {
        const metadata = this.connection.rawConnection.entityMetadatas.find(m => m.name === entityName);
        if (!metadata) {
            return;
        }
        const entityType = metadata.target as Type<any>;
        const storeScope = getStoreScope(metadata);
        if (storeScope === 'storeAware' || storeScope === 'storeRecord') {
            await this.assertSourceEntityIsInStore(ctx, entityType, entityName, id);
            return;
        }
        if (isCatalogEntityReadByOwner(entityType)) {
            if (!(await isCatalogEntityReadable(ctx, this.connection, entityType, id))) {
                throw new EntityNotFoundError(entityName, id);
            }
            return;
        }
        // The same scope as a relation custom field of the type has
        const scope = getRelationTargetScope(this.connection.rawConnection, entityType);
        if (scope.order) {
            await assertOrderIsVisible(ctx, this.connection, id, entityName, id);
            return;
        }
        if (!scope.owned && !scope.stockLocation && !isChannelAwareMetadata(metadata)) {
            return;
        }
        const qb = this.connection
            .getRepository(ctx, entityType)
            .createQueryBuilder('entity')
            .where('entity.id = :id', { id });
        if (readsSellerRowsOnly(ctx)) {
            // An entity type which a Seller cannot own has no rows of the Seller
            if (!restrictToSellerRows(qb, ctx, 'entity')) {
                throw new EntityNotFoundError(entityName, id);
            }
        } else if (scope.stockLocation) {
            // A global admin context reads every Store's locations
            const storeId = getReadStoreId(ctx);
            if (storeId == null) {
                return;
            }
            restrictToStoreStockLocations(qb, 'entity', storeId);
        } else if (scope.owned) {
            // The global entities and those of the Store the context reads; every owner in a global
            // context without a Store
            const owners = getReadableOwners(ctx);
            if (!owners) {
                return;
            }
            applyOwnerFilter(qb, owners, 'entity');
        } else {
            // A global context without a Store reads every Store's entities
            const storeId = getCatalogStoreIdOfRead(ctx);
            if (storeId == null) {
                return;
            }
            this.channelAssignmentService.restrictToChannel(qb, entityType, 'entity', storeId);
        }
        if (!(await qb.getExists())) {
            throw new EntityNotFoundError(entityName, id);
        }
    }

    private async assertSourceEntityIsInStore(
        ctx: RequestContext,
        entityType: Type<any>,
        entityName: string,
        id: ID,
    ) {
        const storeId = getReadStoreId(ctx);
        // A Seller context has no Store unless it names one, and reads only its own rows
        if (storeId == null && !readsSellerRowsOnly(ctx)) {
            return;
        }
        const found = await this.connection.findOneInStore(ctx, entityType, id, storeId, {
            select: ['id'],
            loadEagerRelations: false,
        });
        if (!found) {
            throw new EntityNotFoundError(entityName, id);
        }
    }
}
