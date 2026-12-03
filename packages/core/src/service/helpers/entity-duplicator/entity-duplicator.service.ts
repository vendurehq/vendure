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
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { storeCatalogCondition } from '../channel-assignment/store-catalog-membership';
import { ConfigArgService } from '../config-arg/config-arg.service';
import { isChannelAwareMetadata } from '../utils/is-channel-aware-metadata';
import { getReadStoreId, getStoreScope } from '../utils/store-scope';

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
     * in the active Store, except in a global admin context. If it is ChannelAware, then the source
     * entity must belong to the active Channel. Without this check, an Administrator with a Channel-scoped role could copy
     * an entity out of a Channel they have no access to. The built-in duplicators also scope their
     * own lookups, but a custom duplicator cannot be relied on to do so.
     */
    private async assertSourceEntityIsInScope(ctx: RequestContext, entityName: string, id: ID) {
        const metadata = this.connection.rawConnection.entityMetadatas.find(m => m.name === entityName);
        if (!metadata) {
            return;
        }
        const storeScope = getStoreScope(metadata);
        if (storeScope === 'storeAware' || storeScope === 'storeRecord') {
            await this.assertSourceEntityIsInStore(ctx, metadata.target as Type<any>, entityName, id);
            return;
        }
        if (!isChannelAwareMetadata(metadata)) {
            return;
        }
        // Any other ChannelAware entity, including Product and Collection, whose rows are keyed by
        // Store: each Store has the id of its Channel
        const qb = this.connection
            .getRepository(ctx, metadata.target)
            .createQueryBuilder('entity')
            .where('entity.id = :id', { id });
        // A Product or Collection can be in a Store without a row there: see storeCatalogCondition.
        const inStore =
            typeof metadata.target === 'function'
                ? storeCatalogCondition(qb, metadata.target as Type<any>, 'entity', ctx.channelId, 'member')
                : undefined;
        if (inStore) {
            qb.andWhere(inStore);
        } else {
            qb.leftJoin('entity.channels', 'channel').andWhere('channel.id = :channelId', {
                channelId: ctx.channelId,
            });
        }
        const existsInChannel = await qb.getExists();
        if (!existsInChannel) {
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
        if (storeId == null) {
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
