import { ApiType } from '../../api/common/get-api-type';
import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { VendureEntity } from '../../entity/base/base.entity';

/**
 * @description
 * The GraphQL mutation which caused a write.
 *
 * @docsCategory configuration
 * @docsPage EntityInterceptor
 * @since 4.0.0
 */
export interface EntityInterceptorApiInput {
    /**
     * @description
     * The API which received the mutation.
     */
    apiType: ApiType;
    /**
     * @description
     * The name of the mutation, for example `updateCustomer`.
     */
    operation: string;
    /**
     * @description
     * The arguments of the mutation, as its resolver receives them.
     */
    args: Record<string, unknown>;
}

/**
 * @description
 * The context passed to every method of an {@link EntityInterceptor}.
 *
 * @docsCategory configuration
 * @docsPage EntityInterceptor
 * @since 4.0.0
 */
export interface EntityInterceptorContext {
    /**
     * @description
     * The mutation whose transaction the write is made in. One mutation can write several
     * entities, and each write gets the same `apiInput`. It is `undefined` when the write is not
     * made in the transaction of a mutation with the {@link Transaction} decorator, for example
     * in a job.
     */
    apiInput?: EntityInterceptorApiInput;
}

/**
 * @description
 * The context passed to {@link EntityInterceptor}`.willUpdate()`.
 *
 * @docsCategory configuration
 * @docsPage EntityInterceptor
 * @since 4.0.0
 */
export interface EntityInterceptorUpdateContext<T extends VendureEntity> extends EntityInterceptorContext {
    /**
     * @description
     * The entity as it was loaded from the database for the update, without a lock. It has every
     * column of the entity apart from columns with `select: false`. A relation is only there when
     * the saved entity also has it, and then it only has the `id` of the related entity.
     */
    before: Partial<T>;
    /**
     * @description
     * The property paths of the columns and relations which the update changes, for example
     * `['emailAddress', 'customFields.externalId']`.
     */
    changedFields: string[];
}

/**
 * @description
 * An EntityInterceptor can reject the creation, update or deletion of an entity before it is
 * saved. It works for every entity class which extends {@link VendureEntity}, including the
 * entities which plugins define.
 *
 * Each method returns nothing or an empty string to let the change through, or a message to reject
 * it. A rejection throws an {@link EntityInterceptorRejection}, a `UserInputError` with that
 * message, and the transaction rolls back, also when code catches the error and carries on. A
 * rejection inside a nested `withTransaction()` only rolls back that nested transaction, which is
 * how the merge of a guest order at login keeps the login working.
 *
 * Vendure translates the message as it does its own error messages, so it can be a translation
 * key. A message which is not a key is returned as it is.
 *
 * Interceptors run in the order of the `entityOptions.entityInterceptors` array, and the first
 * rejection stops the change. The `ctx` they get is the {@link RequestContext} of the transaction
 * which the write is made in.
 *
 * Not every write runs interceptors. The
 * [Entity interceptors guide](/guides/developer-guide/entity-interceptors/) explains when they
 * run and lists the writes of Vendure core which they do not see.
 *
 * :::info
 *
 * This is configured via the `entityOptions.entityInterceptors` property of
 * your VendureConfig.
 *
 * :::
 *
 * @example
 * ```ts
 * import { Customer, EntityInterceptor, EntityInterceptorUpdateContext, RequestContext } from '\@vendure/core';
 *
 * // Once a Customer has an external ID, it cannot be changed.
 * export class ExternalIdInterceptor implements EntityInterceptor<Customer> {
 *     entities = [Customer];
 *
 *     willUpdate(
 *         ctx: RequestContext,
 *         customer: Customer,
 *         { before, changedFields }: EntityInterceptorUpdateContext<Customer>,
 *     ) {
 *         if (changedFields.includes('customFields.externalId') && before.customFields?.externalId) {
 *             return 'The external ID of a customer cannot be changed';
 *         }
 *     }
 * }
 * ```
 *
 * @docsCategory configuration
 * @docsPage EntityInterceptor
 * @docsWeight 0
 * @since 4.0.0
 */
export interface EntityInterceptor<T extends VendureEntity = VendureEntity> extends InjectableStrategy {
    /**
     * @description
     * The entity classes which this interceptor runs for. A class also matches its subclasses,
     * so `Session` matches both `AuthenticatedSession` and `AnonymousSession`.
     */
    entities: Array<{ prototype: T }>;

    /**
     * @description
     * Called before a new entity is inserted. When it is inserted with `insert()`, `upsert()` or
     * the QueryBuilder, `entity` holds the inserted values rather than an instance of the class.
     */
    willCreate?(
        ctx: RequestContext,
        entity: T,
        context: EntityInterceptorContext,
    ): Promise<void | string> | void | string;

    /**
     * @description
     * Called before an existing entity is updated: when it is saved with `save()`, and for each
     * row which `update()`, `increment()` or `decrement()` of a repository changes. It is
     * not called when a write changes nothing, or when the write is a deletion which sets `deletedAt`.
     */
    willUpdate?(
        ctx: RequestContext,
        entity: T,
        context: EntityInterceptorUpdateContext<T>,
    ): Promise<void | string> | void | string;

    /**
     * @description
     * Called before an entity is deleted: when it is removed with `remove()` or `softRemove()`,
     * for each row which `delete()` or `softDelete()` of a repository deletes, and when a write
     * sets its `deletedAt` date, which is how Vendure deletes entities such as Product.
     */
    willDelete?(
        ctx: RequestContext,
        entity: T,
        context: EntityInterceptorContext,
    ): Promise<void | string> | void | string;
}
