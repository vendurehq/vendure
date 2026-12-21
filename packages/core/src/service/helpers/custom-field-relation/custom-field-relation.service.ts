import { Injectable } from '@nestjs/common';
import { pick } from '@vendure/common/lib/pick';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { getGraphQlInputName } from '@vendure/common/lib/shared-utils';

import { RequestContext } from '../../../api/common/request-context';
import { EntityNotFoundError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import {
    CustomFieldConfig,
    CustomFields,
    getStoreScopedCustomFields,
    HasCustomFields,
    isStoreScopedCustomField,
    RelationCustomFieldConfig,
} from '../../../config/custom-field/custom-field-types';
import { getReadPoolId, restrictToPool } from '../../../connection/scope/pool-scope';
import { readsSellerRowsOnly, restrictToSellerRows } from '../../../connection/scope/seller-read-scope';
import { restrictToStore } from '../../../connection/scope/store-scope';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { VendureEntity } from '../../../entity/base/base.entity';
import { requireAssignmentScopeId } from '../../../entity/store-assignment/assignment-scope-id';
import { restrictToStoreStockLocations } from '../../services/store-stock-locations';
import { getReadScope } from '../scope/owner-scope';
import { StoreAssignmentService } from '../store-assignment/store-assignment.service';
import { StoreCustomFieldService } from '../store-custom-field/store-custom-field.service';
import { restrictOrdersToReadStore } from '../utils/order-utils';

import {
    getRelationTargetScope,
    restrictToReadableOptionGroups,
    restrictToReadableOwnersAndCustomers,
} from './relation-target-scope';

@Injectable()
export class CustomFieldRelationService {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private storeAssignmentService: StoreAssignmentService,
        private storeCustomFieldService: StoreCustomFieldService,
    ) {}

    /**
     * @description
     * If the entity being created or updated has any custom fields of type `relation`, this
     * method will get the values from the input object and persist those relations in the
     * database.
     */
    async updateRelations<T extends HasCustomFields & VendureEntity>(
        ctx: RequestContext,
        entityType: Type<T>,
        input: { customFields?: { [key: string]: any } },
        entity: T,
    ) {
        if (input.customFields) {
            await this.updateStoreScopedFields(ctx, entityType, input.customFields, entity);
            const relationCustomFields = this.configService.customFields[
                entityType.name as keyof CustomFields
            ]
                .filter(this.isRelationalType)
                .filter(field => !isStoreScopedCustomField(field));

            for (const field of relationCustomFields) {
                const idOrIds = input.customFields[getGraphQlInputName(field)];
                if (idOrIds !== undefined) {
                    const relations = await this.resolveRelationInput(ctx, field, idOrIds);
                    if (relations !== undefined) {
                        const entityWithCustomFields = await this.connection
                            .getRepository(ctx, entityType)
                            .findOne({ where: { id: entity.id } as any, loadEagerRelations: false });
                        entity.customFields = {
                            ...entity.customFields,
                            ...entityWithCustomFields?.customFields,
                            [field.name]: relations,
                            // The relation id column must always be kept in sync with the relation
                            // itself, otherwise a stale id value would conflict with the relation
                            // when persisting, since both map to the same database column.
                            ...(field.list
                                ? {}
                                : {
                                      [`${field.name}Id`]:
                                          relations && !Array.isArray(relations) ? relations.id : null,
                                  }),
                        };
                        await this.connection
                            .getRepository(ctx, entityType)
                            .save(pick(entity, ['id', 'customFields']) as any, { reload: false });
                    }
                }
            }
        }
        return entity;
    }

    /**
     * @description
     * Writes the values of the entity's Store-scoped custom fields (see the `scope`
     * custom field option) from `customFieldsInput` to its assignment row in the given Store
     * (defaults to the active Store; for an entity whose assignment rows are per Store, the
     * active Store). A global Product, ProductVariant or Collection which is in the Store without
     * a row, as in a Store whose `globalCatalog` is `ALL_EXCEPT`, gets a row. {@link updateRelations}
     * calls this; services which save custom field input without calling {@link updateRelations}
     * must call it after the entity is assigned to the Store.
     *
     * @since 4.0.0
     */
    async updateStoreScopedFields(
        ctx: RequestContext,
        entityType: Type<any>,
        customFieldsInput: { [key: string]: any } | undefined,
        entity: VendureEntity,
        scopeId?: ID,
    ) {
        const storeScoped = getStoreScopedCustomFields(this.configService.customFields, entityType.name);
        if (!storeScoped.length || !customFieldsInput) {
            return;
        }
        // Read only when a value is written: it throws in a context without a Store
        const rowScopeId = () => scopeId ?? requireAssignmentScopeId(ctx);
        // Only the input's own properties: the input may be an entity's `customFields` object, on
        // which Store-scoped names are getters which throw (see guardStoreScopedCustomFields)
        const input = (key: string) =>
            Object.prototype.hasOwnProperty.call(customFieldsInput, key) ? customFieldsInput[key] : undefined;
        const values: Record<string, unknown> = {};
        for (const field of storeScoped) {
            if (this.isRelationalType(field)) {
                let idOrIds = input(getGraphQlInputName(field));
                const byName = input(field.name);
                if (idOrIds === undefined && byName !== undefined) {
                    // Keyed by the field name, as by the Importer: `{ id }` (or an entity), a list of
                    // them, or null
                    idOrIds = Array.isArray(byName)
                        ? byName.map((value: any) => value?.id ?? value)
                        : (byName?.id ?? byName);
                }
                if (idOrIds !== undefined) {
                    // Related entities must be in the Store the value is written for
                    const relation = await this.resolveRelationInput(ctx, field, idOrIds, rowScopeId());
                    if (relation !== undefined) {
                        values[field.name] = relation;
                    }
                }
            } else if (input(field.name) !== undefined) {
                values[field.name] = input(field.name);
            }
        }
        if (!Object.keys(values).length) {
            return;
        }
        // The values which a save() through the TransactionalConnection already wrote are left out
        const toWrite = this.storeCustomFieldService.withoutPersistedValues(
            ctx,
            entityType,
            entity,
            rowScopeId(),
            values,
        );
        await this.storeCustomFieldService.updateCustomFields(
            ctx,
            entityType,
            entity.id,
            rowScopeId(),
            toWrite,
        );
    }

    /**
     * Resolves the input of a relation custom field: `null` removes the relation, an id (or a list
     * of ids for `list` fields) loads the related entities, throwing an {@link EntityNotFoundError}
     * for an unknown id, and input of the wrong shape is ignored (`undefined`).
     */
    private async resolveRelationInput(
        ctx: RequestContext,
        field: RelationCustomFieldConfig,
        idOrIds: unknown,
        // The Store the value is written for; its targets must be in it
        channelId?: ID,
    ): Promise<VendureEntity | VendureEntity[] | null | undefined> {
        if (idOrIds === null) {
            return null;
        }
        if (field.list && Array.isArray(idOrIds) && idOrIds.every(id => this.isId(id))) {
            return await this.findTargetsOrThrow(ctx, field, idOrIds, false, channelId);
        }
        if (!field.list && this.isId(idOrIds)) {
            // An unknown id throws an EntityNotFoundError
            return (await this.findTargetsOrThrow(ctx, field, [idOrIds], false, channelId))[0];
        }
        return undefined;
    }

    /**
     * @description
     * Throws an {@link EntityNotFoundError} if any of the given ids does not belong to an entity
     * of the type the relation custom field points at. If that type has a Store assignment entity, the entity
     * must also be assigned to the active Store, and if it is StoreAware or a Store record, it
     * must be in the active Store (except in a global admin context). `null` and `undefined` pass, since they clear or
     * leave alone the relation.
     *
     * Without this check, an unknown id on a single relation fails as a raw foreign key error from
     * the database, an unknown id in a list relation is silently dropped, and a relation can link
     * to an entity of a Store the caller has no access to.
     */
    async assertRelationsExist(
        ctx: RequestContext,
        field: RelationCustomFieldConfig,
        idOrIds: ID | ID[] | null | undefined,
    ): Promise<void> {
        if (idOrIds == null) {
            return;
        }
        const ids = (Array.isArray(idOrIds) ? idOrIds : [idOrIds]).filter(id => this.isId(id));
        if (ids.length === 0) {
            return;
        }
        await this.findTargetsOrThrow(ctx, field, ids, true);
    }

    /**
     * Loads the target entities with the given ids. A target with a Store assignment entity is limited to the given
     * Store, by default the active one. A StoreAware target or a Store record is limited to the
     * given Store, or without one to the Store a read in the context sees (see
     * `ReadScope.filterStoreId`). A PoolScoped target is limited to the pool a read in the context sees
     * (see `getReadPoolId()`). It throws an
     * {@link EntityNotFoundError} for the first id which matches none. One query either way, so
     * checking the ids costs nothing extra where the entities are needed anyway.
     */
    private async findTargetsOrThrow(
        ctx: RequestContext,
        field: RelationCustomFieldConfig,
        ids: ID[],
        idsOnly: boolean,
        channelId?: ID,
    ): Promise<VendureEntity[]> {
        if (ids.length === 0) {
            return [];
        }
        const qb = this.connection
            .getRepository(ctx, field.entity)
            .createQueryBuilder('target')
            .where('target.id IN (:...ids)', { ids });
        if (idsOnly) {
            qb.select('target.id');
        }
        const scope = getRelationTargetScope(this.connection.rawConnection, field.entity);
        if (readsSellerRowsOnly(ctx)) {
            // A Seller context links only its Seller's own rows
            if (scope.optionGroup) {
                restrictToReadableOptionGroups(ctx, qb, 'target', scope);
            } else {
                restrictToSellerRows(qb, ctx, 'target');
            }
        } else if (scope.channelAware) {
            // A global context without a Store links to the entities of every Store
            const storeId = channelId ?? getReadScope(ctx).catalogStoreId;
            if (storeId != null) {
                this.storeAssignmentService.restrictToStoreMembers(qb, field.entity, 'target', storeId);
            }
        } else if (scope.order) {
            if (channelId != null) {
                restrictToStore(qb, 'storeRecord', 'target', channelId);
            } else {
                restrictOrdersToReadStore(qb, ctx, 'target');
            }
        } else if (scope.stockLocation) {
            const storeId = channelId ?? getReadScope(ctx).filterStoreId;
            if (storeId != null) {
                restrictToStoreStockLocations(qb, 'target', storeId);
            }
        } else if (scope.storeScope) {
            const storeId = channelId ?? getReadScope(ctx).filterStoreId;
            if (storeId != null) {
                restrictToStore(qb, scope.storeScope, 'target', storeId);
            }
        }
        if (!readsSellerRowsOnly(ctx)) {
            restrictToReadableOwnersAndCustomers(ctx, qb, 'target', scope, channelId);
        }
        if (scope.poolScoped && !readsSellerRowsOnly(ctx)) {
            const poolId = await getReadPoolId(ctx, this.connection);
            if (poolId != null) {
                restrictToPool(qb, 'target', poolId);
            }
        }
        const found = await qb.getMany();
        const missing = ids.find(id => !found.some(entity => idsAreEqual(entity.id, id)));
        if (missing !== undefined) {
            throw new EntityNotFoundError(field.entity.name, missing);
        }
        return found;
    }

    /**
     * @description
     * Returns the relation paths, such as `customFields.featuredAsset`, of the relation custom
     * fields which the input sets. Pass them when reloading the entity after an update, so that the
     * reloaded entity holds the relations the input set. Store-scoped fields are left out: they
     * are stored on the Store assignment entity, so they are not relations of the entity.
     */
    getRelationPathsInInput<T extends HasCustomFields & VendureEntity>(
        entityType: Type<T>,
        input: { customFields?: { [key: string]: any } },
    ): string[] {
        if (!input.customFields) {
            return [];
        }
        return (this.configService.customFields[entityType.name as keyof CustomFields] ?? [])
            .filter(this.isRelationalType)
            .filter(field => !isStoreScopedCustomField(field))
            .filter(field => input.customFields?.[getGraphQlInputName(field)] !== undefined)
            .map(field => `customFields.${field.name}`);
    }

    private isRelationalType(this: void, input: CustomFieldConfig): input is RelationCustomFieldConfig {
        return input.type === 'relation';
    }

    private isId(input: unknown): input is ID {
        return typeof input === 'string' || typeof input === 'number';
    }
}
