import { ID, Type } from '@vendure/common/lib/shared-types';

import type { RequestContext } from '../../api/common/request-context';
import { InternalServerError } from '../../common/error/errors';
import type { VendureEntity } from '../base/base.entity';

/**
 * @description
 * The names of the relation fields among the given Store-scoped custom fields: those whose type
 * is an entity or a list of entities.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export type StoreCustomFieldRelations<Fields> = {
    [K in keyof Fields]-?: NonNullable<Fields[K]> extends VendureEntity | VendureEntity[] ? K : never;
}[keyof Fields] &
    string;

/**
 * @description
 * Options for reading the Store-scoped custom fields of an entity, e.g. with
 * `product.getStoreCustomFields(ctx, options)`.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export interface StoreCustomFieldsOptions<Fields> {
    /**
     * @description
     * The relation fields to load. Other relation fields are not set.
     */
    relations?: Array<StoreCustomFieldRelations<Fields>>;
    /**
     * @description
     * The Store to read the values of. Defaults to the active Store of the RequestContext.
     */
    storeId?: ID;
}

/**
 * Reads and writes the Store-scoped custom fields of entities. Implemented by the
 * StoreCustomFieldService, which registers itself on bootstrap, so that entity classes and the
 * TransactionalConnection can use it without importing it.
 */
interface StoreCustomFieldHandler {
    getStoreCustomFields(
        ctx: RequestContext,
        entityType: Type<any>,
        entity: { id: ID },
        options?: StoreCustomFieldsOptions<any>,
    ): Promise<Record<string, unknown> | undefined>;
    applyStoreCustomFields(ctx: RequestContext, result: unknown): Promise<void>;
    persistStoreCustomFields(ctx: RequestContext, result: unknown, entityType?: unknown): Promise<void>;
    assertStoreCustomFieldsWritable(ctx: RequestContext, input: unknown, entityType?: unknown): void;
}

/**
 * The handlers of the apps bootstrapped in this process, e.g. a server and a worker. Like
 * `getConfig()`, reads are process-wide: the most recently bootstrapped app which is still running
 * serves them.
 */
const handlerRegistry: StoreCustomFieldHandler[] = [];

/**
 * @internal
 * Called by the StoreCustomFieldService on bootstrap.
 */
export function registerStoreCustomFieldHandler(value: StoreCustomFieldHandler) {
    handlerRegistry.push(value);
}

/**
 * @internal
 * Called by the StoreCustomFieldService on shutdown, so that a closed app no longer serves reads.
 */
export function unregisterStoreCustomFieldHandler(value: StoreCustomFieldHandler) {
    const index = handlerRegistry.lastIndexOf(value);
    if (index !== -1) {
        handlerRegistry.splice(index, 1);
    }
}

function currentHandler(): StoreCustomFieldHandler | undefined {
    return handlerRegistry[handlerRegistry.length - 1];
}

/**
 * @internal
 * The implementation of the `getStoreCustomFields()` method of the entities with a Store assignment entity.
 */
export async function readStoreCustomFields<Fields>(
    ctx: RequestContext,
    entityType: Type<any>,
    entity: { id: ID },
    options?: StoreCustomFieldsOptions<Fields>,
): Promise<Fields | undefined> {
    const handler = currentHandler();
    if (!handler) {
        throw new InternalServerError(
            `Cannot read the Store-scoped custom fields of ${entityType.name} before the app has bootstrapped`,
        );
    }
    if (entity.id == null) {
        // Not saved yet, so not assigned to any Store
        return undefined;
    }
    return (await handler.getStoreCustomFields(ctx, entityType, entity, options)) as Fields | undefined;
}

/**
 * @internal
 * Sets the values of the Store-scoped custom fields in the Store of `ctx` on the `customFields`
 * of the entities in `result` (the result of a repository or QueryBuilder read, including the
 * entities of its loaded relations). Called by the TransactionalConnection after reads.
 */
export async function applyStoreCustomFields(ctx: RequestContext, result: unknown): Promise<void> {
    await currentHandler()?.applyStoreCustomFields(ctx, result);
}

/**
 * @internal
 * Writes the Store-scoped custom field values which have changed on the `customFields` of the
 * saved entities to the Store of `ctx`. Called by the TransactionalConnection after `save()`.
 */
export async function persistStoreCustomFields(
    ctx: RequestContext,
    result: unknown,
    entityType?: unknown,
): Promise<void> {
    await currentHandler()?.persistStoreCustomFields(ctx, result, entityType);
}

/**
 * @internal
 * Throws if a Store-scoped custom field value changed on the entities to save and `ctx` has no
 * Store. Called by the TransactionalConnection before `save()`, so that nothing is written then.
 */
export function assertStoreCustomFieldsWritable(
    ctx: RequestContext,
    input: unknown,
    entityType?: unknown,
): void {
    currentHandler()?.assertStoreCustomFieldsWritable(ctx, input, entityType);
}
