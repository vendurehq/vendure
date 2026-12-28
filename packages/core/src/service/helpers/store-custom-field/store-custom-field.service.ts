import { Injectable, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ID, Type } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { InternalServerError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { Logger } from '../../../config/logger/vendure-logger';
import { findOptionsArrayToObject } from '../../../connection/find-options-array-to-object';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { VendureEntity } from '../../../entity/base/base.entity';
import {
    getAssignmentScopeId,
    requireAssignmentScopeId,
} from '../../../entity/store-assignment/assignment-scope-id';
import {
    getStoreAssignmentEntities,
    LOADED_STORE_ASSIGNMENT_PROPERTY,
} from '../../../entity/store-assignment/store-assignment-registry';
import {
    registerStoreCustomFieldHandler,
    StoreCustomFieldsOptions,
    unregisterStoreCustomFieldHandler,
} from '../../../entity/store-assignment/store-custom-fields';
import { loadBatched, requireStoreId, rowWhere } from '../store-assignment/assignment-rows';
import {
    StoreAssignmentService,
    StoreScopedCustomFields,
} from '../store-assignment/store-assignment.service';

type AnyEntity = Type<any>;

/**
 * @description
 * Reads and writes the values of Store-scoped custom fields (`scope: 'store'`), which the Store
 * assignment rows of an entity hold: one set of values for each Store. See
 * {@link StoreAssignmentEntity}.
 *
 * Code rarely needs to call it: the TransactionalConnection sets the values of the Store of the
 * context on the `customFields` of the entities it reads, and writes the changed values on
 * `save()`. Entities expose {@link StoreCustomFieldService.getStoreCustomFields} as a typed method,
 * such as `product.getStoreCustomFields(ctx)`.
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
@Injectable()
export class StoreCustomFieldService implements OnApplicationBootstrap, OnApplicationShutdown {
    private storeScopedFieldsByType?: Map<AnyEntity, StoreScopedCustomFields>;
    /**
     * The JSON of the Store-scoped values set on a `customFields` object when it was loaded, so that
     * persistStoreCustomFields() only writes values which have changed since.
     */
    private readonly loadedStoreValues = new WeakMap<object, Record<string, string>>();

    constructor(
        private connection: TransactionalConnection,
        private requestContextCache: RequestContextCacheService,
        private storeAssignmentService: StoreAssignmentService,
    ) {}

    onApplicationBootstrap() {
        // Serves `getStoreCustomFields()` on entities such as Product, and the reads and writes of
        // Store-scoped custom fields by the TransactionalConnection
        registerStoreCustomFieldHandler(this);
    }

    onApplicationShutdown() {
        unregisterStoreCustomFieldHandler(this);
    }

    /**
     * The entity's assignment row in the Store, with its custom field relations, to
     * write Store-scoped custom field values to. A Product, ProductVariant or Collection can be in a
     * Store without a row there, as in a Store whose `globalCatalog` is `ALL_EXCEPT`: it gets a row (an
     * override row) on the first write. `undefined` if the entity is not in the Store.
     */
    private async findOrInsertRowForValues(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityId: ID,
        storeId: ID,
    ): Promise<any> {
        const meta = this.storeAssignmentService.getMetadataOrThrow(entityType);
        const findRow = () =>
            this.connection.getRepository(ctx, meta.target).findOne({
                where: rowWhere(meta, entityId, storeId),
                relations: findOptionsArrayToObject(meta.dataRelations),
            });
        const row = await findRow();
        if (row) {
            return row;
        }
        if (!(await this.storeAssignmentService.insertRowToHoldValues(ctx, entityType, entityId, storeId))) {
            return;
        }
        return (await findRow()) ?? undefined;
    }

    /**
     * @description
     * Writes Store-scoped custom field values to the entity's assignment row in the given Store.
     * Relation fields take the related entity (or `{ id }`), or
     * `null`. A global entity in a Store whose `globalCatalog` is `ALL_EXCEPT` has no row there: the
     * first write inserts one (an override row), which makes it an explicit member of the Store,
     * so it stays in the Store if `globalCatalog` later becomes `ONLY`.
     */
    async updateCustomFields(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityId: ID,
        storeId: ID,
        values: Record<string, unknown>,
    ): Promise<void> {
        if (!Object.keys(values).length) {
            return;
        }
        requireStoreId(storeId);
        const meta = this.storeAssignmentService.getMetadataOrThrow(entityType);
        const repo = this.connection.getRepository(ctx, meta.target);
        const row = await this.findOrInsertRowForValues(ctx, entityType, entityId, storeId);
        if (!row) {
            Logger.warn(
                `Store-scoped custom fields of ${entityType.name} ${String(entityId)} were not saved, ` +
                    `because it is not in the Store ${String(storeId)}`,
            );
            return;
        }
        row.customFields = { ...row.customFields, ...values };
        await repo.save(row, { reload: false });
    }

    /**
     * @description
     * Returns the values of the entity's Store-scoped custom fields in the active Store. A field
     * is `null` if the entity is not in the Store or the value is not set. Relation fields are
     * resolved separately, by the GraphQL relation resolver.
     *
     * Like {@link StoreAssignmentService.getAssignment}, if an entity is passed which a
     * ListQueryBuilder list loaded with the `loadStoreAssignment` option, its row is used without
     * a query.
     */
    async getCustomFieldValues(
        ctx: RequestContext,
        entityName: string,
        entityOrId: ID | { id: ID } | undefined,
        fieldNames: string[],
    ): Promise<Record<string, unknown>> {
        const meta = this.storeAssignmentService.getMetadataByEntityName(entityName);
        const entityId = typeof entityOrId === 'object' ? entityOrId?.id : entityOrId;
        const values =
            meta && entityOrId != null && entityId != null
                ? await this.getStoreCustomFields(ctx, meta.entityType, entityOrId)
                : undefined;
        const result: Record<string, unknown> = {};
        for (const name of fieldNames) {
            result[name] = values?.[name] ?? null;
        }
        return result;
    }

    /**
     * @description
     * Returns the values of the entity's Store-scoped custom fields in a Store (the active Store by
     * default; `options.storeId` is the id of the Store), or `undefined` if the entity is not in
     * that Store. An entity which
     * is in the Store without a row there, as a global Product is in a Store whose `globalCatalog`
     * is `ALL_EXCEPT`, reads the fields' `defaultValue`s. Relation fields are only set if they are listed
     * in `options.relations`. A context without a Store, such as `RequestContext.empty()`, reads
     * `undefined` unless a Store is given.
     *
     * Entities expose this as a typed method, e.g. `product.getStoreCustomFields(ctx)`. An entity
     * loaded with a RequestContext already has the values of its Store on `customFields`, so this
     * is for reading the values of another Store (`options.storeId`), loading relation fields,
     * or reading the values of an entity loaded without a RequestContext.
     *
     * Reads without relations made in the same tick are batched into one query, and reuse the row
     * loaded with the entity, if any.
     */
    async getStoreCustomFields(
        ctx: RequestContext,
        entityType: AnyEntity,
        entityOrId: ID | { id: ID },
        options: StoreCustomFieldsOptions<any> = {},
    ): Promise<Record<string, unknown> | undefined> {
        const meta = this.storeAssignmentService.getMetadataOrThrow(entityType);
        const storeId = options.storeId ?? getAssignmentScopeId(ctx);
        if (storeId == null) {
            // A context without a Store reads no Store-scoped values, as entity reads do
            return undefined;
        }
        const relations = (options.relations ?? []).map(name => `customFields.${name}`);
        const unknownRelations = relations.filter(path => !meta.dataRelations.includes(path));
        if (unknownRelations.length) {
            const names = unknownRelations.map(p => JSON.stringify(p)).join(', ');
            throw new InternalServerError(
                `${names} of ${entityType.name} is not a Store-scoped relation custom field`,
            );
        }
        const entityId = typeof entityOrId === 'object' ? entityOrId.id : entityOrId;
        let row: any;
        if (!relations.length) {
            row = await this.storeAssignmentService.getAssignment(ctx, entityType, entityOrId, storeId);
        } else {
            row = await this.connection.getRepository(ctx, meta.target).findOne({
                where: rowWhere(meta, entityId, storeId),
                relations: findOptionsArrayToObject(relations),
            });
        }
        if (!row) {
            // A member of the Store without a row reads the values its first row will start with.
            // A copy, because callers in the same tick share the batch's result for the entity.
            const values = await loadBatched(
                ctx,
                this.requestContextCache,
                `StoreCustomFieldService.withoutRow.${entityType.name}`,
                storeId,
                entityId,
                ids => this.getValuesOfMembersWithoutRow(ctx, entityType, ids, storeId),
            );
            return values && structuredClone(values);
        }
        // A copy, so that changing it does not change a row loaded with a list. Only the entity
        // type's Store-scoped values, not the assignment entity's own custom fields (a Listing's)
        const fields = this.getStoreScopedFieldsByType().get(entityType);
        const fieldNames = [
            ...(fields?.columns ?? []),
            ...(fields?.singleRelations ?? []),
            ...(fields?.listRelations ?? []),
        ];
        return Object.fromEntries(
            Object.entries(row.customFields ?? {}).filter(([name]) => fieldNames.includes(name)),
        );
    }

    /**
     * @description
     * Sets the values of the Store-scoped custom fields in the Store of `ctx` on the
     * `customFields` object of every entity in `result` which has Store-scoped custom fields,
     * including the entities of loaded relations (e.g. `order.lines[].productVariant.product`), so
     * that `product.customFields.storeNote` reads the value of that Store. Each entity type takes
     * one query, and rows already loaded by a ListQueryBuilder list are reused. An entity in the
     * Store without a row reads the `defaultValue`s, and one which is not in the Store, or read in a
     * context without a Store, reads `null`.
     *
     * The TransactionalConnection calls this after every read made with a RequestContext, so code
     * rarely needs to call it. Relation fields are not loaded, as with ordinary relation custom
     * fields, but the `<name>Id` of a single relation is set.
     *
     * @since 4.0.0
     */
    async applyStoreCustomFields(ctx: RequestContext, result: unknown): Promise<void> {
        const fieldsByType = this.getStoreScopedFieldsByType();
        if (!fieldsByType.size || result == null || typeof result !== 'object') {
            return;
        }
        const found = new Map<AnyEntity, Map<string, any[]>>();
        const visited = new Set<object>();
        const visit = (value: unknown) => {
            if (value == null || typeof value !== 'object' || visited.has(value)) {
                return;
            }
            visited.add(value);
            if (Array.isArray(value)) {
                value.forEach(visit);
                return;
            }
            if (!(value instanceof VendureEntity)) {
                // e.g. the `{ entities, raw }` result of getRawAndEntities()
                if ('entities' in value) {
                    visit((value as any).entities);
                }
                return;
            }
            const type = value.constructor as AnyEntity;
            if (fieldsByType.has(type) && value.id != null) {
                const byId = found.get(type) ?? new Map<string, any[]>();
                const key = String(value.id);
                byId.set(key, [...(byId.get(key) ?? []), value]);
                found.set(type, byId);
            }
            // Loaded relations, including relations inside customFields. Only own data properties:
            // getters are skipped, such as the @Calculated properties which the entity subscriber
            // defines on loaded entities (e.g. Order.discounts throws if its lines are not joined),
            // and the getters of Store-scoped names on customFields.
            for (const property of ownDataValues(value)) {
                if (property && typeof property === 'object') {
                    if (property instanceof VendureEntity || Array.isArray(property)) {
                        visit(property);
                    } else if (!(property instanceof Date)) {
                        for (const nested of ownDataValues(property)) {
                            if (nested instanceof VendureEntity || Array.isArray(nested)) {
                                visit(nested);
                            }
                        }
                    }
                }
            }
        };
        visit(result);
        for (const [type, byId] of found) {
            const names = fieldsByType.get(type)?.columns ?? [];
            // The Store of the rows; a global or Seller context without a Store reads null
            const scopeId = getAssignmentScopeId(ctx);
            const rows =
                scopeId == null ? new Map<string, any>() : await this.getRows(ctx, type, byId, scopeId);
            // Members without a row read the defaults, which only matter if a field has one
            const withoutRow = [...byId.keys()].filter(id => !rows.has(id));
            const defaults =
                scopeId == null || !Object.keys(fieldsByType.get(type)?.defaults ?? {}).length
                    ? new Map<string, Record<string, unknown>>()
                    : await this.getValuesOfMembersWithoutRow(ctx, type, withoutRow, scopeId);
            for (const [id, entities] of byId) {
                const row = rows.get(id);
                const values = row?.customFields ?? defaults.get(id);
                for (const entity of entities) {
                    if (row) {
                        // So that getStoreCustomFields() and the GraphQL resolver reuse it
                        entity[LOADED_STORE_ASSIGNMENT_PROPERTY] = row;
                    }
                    const customFields = entity.customFields ?? (entity.customFields = {});
                    const loaded: Record<string, string> = {};
                    for (const name of names) {
                        // An entity which is not in the Store, or read without a Store, reads null
                        customFields[name] = values?.[name] ?? null;
                        loaded[name] = JSON.stringify(customFields[name]);
                    }
                    this.loadedStoreValues.set(customFields, loaded);
                }
            }
        }
    }

    /**
     * The assignment rows in the Store of the entities found by
     * applyStoreCustomFields(), reusing the rows loaded with them.
     */
    private async getRows(
        ctx: RequestContext,
        type: AnyEntity,
        byId: Map<string, any[]>,
        scopeId: ID,
    ): Promise<Map<string, any>> {
        const rows = new Map<string, any>();
        const toLoad: string[] = [];
        for (const [id, entities] of byId) {
            const loaded = this.storeAssignmentService.getLoadedAssignment(type, entities[0], scopeId);
            if (loaded) {
                rows.set(id, loaded);
            } else {
                toLoad.push(id);
            }
        }
        if (toLoad.length) {
            for (const [id, row] of await this.storeAssignmentService.getAssignments(
                ctx,
                type,
                toLoad,
                scopeId,
            )) {
                rows.set(id, row);
            }
        }
        return rows;
    }

    /**
     * The Store-scoped custom field values of the given entities which are in the Store without a
     * row there, as global entities are in a Store whose `globalCatalog` is `ALL_EXCEPT`, and as every
     * entity whose rows only hold values (`valuesOnly`) is: each field's `defaultValue`, `null`
     * without one, and `[]` for a list relation. They are what the row written on the first write
     * starts with. Entities which are not in the Store are left out.
     */
    private async getValuesOfMembersWithoutRow(
        ctx: RequestContext,
        type: AnyEntity,
        entityIds: ID[],
        scopeId: ID,
    ): Promise<Map<string, Record<string, unknown>>> {
        const result = new Map<string, Record<string, unknown>>();
        const fields = this.getStoreScopedFieldsByType().get(type);
        if (!entityIds.length || !fields) {
            return result;
        }
        const { defaults } = fields;
        const values: Record<string, unknown> = {};
        for (const name of [...fields.columns, ...fields.singleRelations]) {
            values[name] = defaults[name] ?? null;
        }
        for (const name of fields.listRelations) {
            values[name] = [];
        }
        for (const id of await this.storeAssignmentService.getIdsReadWithoutRow(
            ctx,
            type,
            entityIds,
            scopeId,
        )) {
            // Each entity gets its own copy, so that changing a list or struct value changes
            // neither another entity nor the config
            result.set(id, structuredClone(values));
        }
        return result;
    }

    /**
     * The Store-scoped custom fields of each entity type which has any, from the `customFields` of
     * its assignment entity.
     */
    private getStoreScopedFieldsByType(): Map<AnyEntity, StoreScopedCustomFields> {
        if (!this.storeScopedFieldsByType) {
            const map = new Map<AnyEntity, StoreScopedCustomFields>();
            for (const options of getStoreAssignmentEntities().values()) {
                const fields = this.storeAssignmentService.getMetadata(options.entity())?.customFields;
                if (fields && (fields.columns.length || fields.listRelations.length)) {
                    map.set(options.entity(), fields);
                }
            }
            this.storeScopedFieldsByType = map;
        }
        return this.storeScopedFieldsByType;
    }

    /**
     * @description
     * Writes the Store-scoped custom field values which code has changed on the `customFields` of
     * the given entities since they were loaded (see {@link StoreCustomFieldService.applyStoreCustomFields})
     * to their assignment rows in the Store of `ctx`. A single relation can be changed by setting
     * the related entity (or `null`) or its `<name>Id`, and a list relation by setting the array.
     * A global Product, ProductVariant or Collection in the Store without a row gets one. Throws if
     * a value changed and the context has no Store.
     *
     * The TransactionalConnection calls this after `save()` on a repository obtained with a
     * RequestContext. An entity which is not in the Store yet is skipped: entity services write the
     * values of their input once the entity is assigned.
     *
     * @since 4.0.0
     */
    async persistStoreCustomFields(
        ctx: RequestContext,
        result: unknown,
        entityType?: AnyEntity,
    ): Promise<void> {
        const fieldsByType = this.getStoreScopedFieldsByType();
        // A context without a Store has none to write the values to: they are written with an
        // explicit Store id, through updateCustomFields(), and the assert below refuses others
        if (getAssignmentScopeId(ctx) == null || !fieldsByType.size || result == null) {
            return;
        }
        // Entities, or plain objects with an id saved with the repository of `entityType`
        const entities = (Array.isArray(result) ? result : [result]).filter(
            (e): e is { id: ID; customFields?: Record<string, any> } =>
                e != null && typeof e === 'object' && e.id != null,
        );
        for (const entity of entities) {
            const changes = this.getChangedStoreScopedValues(entity, entityType);
            if (!changes) {
                continue;
            }
            const { type, fields, customFields, loaded, values } = changes;
            const meta = this.storeAssignmentService.getMetadataOrThrow(type);
            // A context without a Store has no row to write to: an error, not a lost value
            const storeId = requireAssignmentScopeId(ctx);
            const repo = this.connection.getRepository(ctx, meta.target);
            const row = await this.findOrInsertRowForValues(ctx, type, entity.id, storeId);
            if (!row) {
                continue;
            }
            row.customFields = { ...row.customFields, ...values };
            await repo.save(row, { reload: false });
            if (this.storeAssignmentService.getLoadedAssignment(type, entity, storeId)) {
                // Replace the row loaded with the entity, which getStoreCustomFields() would reuse
                (entity as any)[LOADED_STORE_ASSIGNMENT_PROPERTY] = row;
            }
            const written: Record<string, string> = { ...loaded };
            for (const name of fields.columns.filter(n =>
                Object.prototype.hasOwnProperty.call(customFields, n),
            )) {
                written[name] = JSON.stringify(customFields[name] ?? null);
            }
            for (const name of fields.singleRelations.filter(relation => relation in values)) {
                written[`${name}Id`] = JSON.stringify((values[name] as { id: ID } | null)?.id ?? null);
            }
            this.loadedStoreValues.set(customFields, written);
        }
    }

    /**
     * @internal
     * Throws, before anything is saved, if a Store-scoped custom field value changed on the
     * entities to save (see {@link StoreCustomFieldService.persistStoreCustomFields}) and the
     * context has no Store to write it to. The TransactionalConnection calls this before `save()`,
     * so that a save without a Store writes neither the entity nor its values.
     */
    assertStoreCustomFieldsWritable(ctx: RequestContext, input: unknown, entityType?: AnyEntity): void {
        if (input == null || !this.getStoreScopedFieldsByType().size) {
            return;
        }
        for (const entity of Array.isArray(input) ? input : [input]) {
            const changes =
                entity != null && typeof entity === 'object'
                    ? this.getChangedStoreScopedValues(entity, entityType)
                    : undefined;
            if (changes) {
                requireAssignmentScopeId(ctx);
            }
        }
    }

    /**
     * The Store-scoped custom field values which code has changed on the entity's `customFields`
     * since it was loaded, keyed by field name, with single relations as the related entity (or
     * `{ id }`, or `null`). `undefined` if there are none.
     */
    private getChangedStoreScopedValues(entity: object, entityType: AnyEntity | undefined) {
        const type = (entity instanceof VendureEntity ? entity.constructor : entityType) as AnyEntity;
        const fields = this.getStoreScopedFieldsByType().get(type);
        const customFields: Record<string, any> | undefined = (entity as any).customFields;
        if (!fields || !customFields) {
            return undefined;
        }
        const loaded = this.loadedStoreValues.get(customFields) ?? {};
        const has = (name: string) => Object.prototype.hasOwnProperty.call(customFields, name);
        const changed = (name: string) =>
            has(name) && JSON.stringify(customFields[name] ?? null) !== (loaded[name] ?? 'null');
        const values: Record<string, unknown> = {};
        for (const name of fields.singleRelations) {
            if (has(name) && customFields[name] !== undefined) {
                values[name] = customFields[name];
            } else if (changed(`${name}Id`)) {
                const id = customFields[`${name}Id`];
                values[name] = id == null ? null : { id };
            }
        }
        for (const name of fields.listRelations) {
            if (has(name) && Array.isArray(customFields[name])) {
                values[name] = customFields[name];
            }
        }
        for (const name of fields.columns) {
            const isRelationId = fields.singleRelations.some(relation => `${relation}Id` === name);
            if (!isRelationId && changed(name)) {
                values[name] = customFields[name];
            }
        }
        return Object.keys(values).length ? { type, fields, customFields, loaded, values } : undefined;
    }

    /**
     * @description
     * Leaves out of `values` (Store-scoped custom field values to write, keyed by field name, with
     * single relations given as the related entity or `null`) those which the entity's `customFields`
     * already holds as written to the Store: by a `save()` through the TransactionalConnection (see
     * {@link StoreCustomFieldService.persistStoreCustomFields}), or as loaded. So that entity
     * services, which also write the values of their input, do not write them twice.
     *
     * @internal
     */
    withoutPersistedValues(
        ctx: RequestContext,
        entityType: AnyEntity,
        entity: object,
        storeId: ID,
        values: Record<string, unknown>,
    ): Record<string, unknown> {
        const customFields: object | undefined = (entity as any).customFields;
        const persisted = customFields && this.loadedStoreValues.get(customFields);
        const loadedScopeId = getAssignmentScopeId(ctx);
        // The tracked values are those of the context's Store
        if (!persisted || loadedScopeId == null || !idsAreEqual(storeId, loadedScopeId)) {
            return values;
        }
        const result: Record<string, unknown> = {};
        for (const [name, value] of Object.entries(values)) {
            if (Array.isArray(value)) {
                // List relations are not tracked
                result[name] = value;
                continue;
            }
            const isRelation =
                (value != null && typeof value === 'object' && 'id' in value) || `${name}Id` in persisted;
            const json = isRelation
                ? JSON.stringify((value as { id: ID } | null)?.id ?? null)
                : JSON.stringify(value ?? null);
            if (persisted[isRelation ? `${name}Id` : name] !== json) {
                result[name] = value;
            }
        }
        return result;
    }

    /**
     * @description
     * Returns the custom field values to give a copy of the entity, as `customFields` input of its
     * create method, e.g. in an {@link EntityDuplicator}: its ordinary custom fields, plus its
     * Store-scoped ones in the active Store. `unique` Store-scoped fields are left out, since
     * the copy is created in the same Store.
     *
     * @since 4.0.0
     */
    async getCustomFieldsToCopy(
        ctx: RequestContext,
        entityType: AnyEntity,
        entity: { id: ID; customFields?: object },
    ): Promise<Record<string, unknown>> {
        const meta = this.storeAssignmentService.getMetadata(entityType);
        const listRelations = this.getStoreScopedFieldsByType().get(entityType)?.listRelations ?? [];
        const storeValues = meta
            ? await this.getStoreCustomFields(ctx, entityType, entity, { relations: listRelations })
            : undefined;
        // Spreading copies only own properties, not the getters of Store-scoped names
        const result: Record<string, unknown> = { ...entity.customFields, ...storeValues };
        for (const name of listRelations) {
            // As create input, which takes list relations as `<name>Ids`
            const related = result[name];
            delete result[name];
            if (Array.isArray(related)) {
                result[`${name}Ids`] = related.map((item: { id: ID }) => item.id);
            }
        }
        for (const name of meta?.uniqueCustomFields ?? []) {
            delete result[name];
        }
        return result;
    }
}

/**
 * The values of an object's own data properties, without calling any getters.
 */
function ownDataValues(value: object): unknown[] {
    const values: unknown[] = [];
    for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
        if ('value' in descriptor) {
            values.push(descriptor.value);
        }
    }
    return values;
}
