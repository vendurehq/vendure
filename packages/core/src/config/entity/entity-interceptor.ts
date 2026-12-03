import { Type } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { VendureEntity } from '../../entity/base/base.entity';

/**
 * @description
 * The context passed to {@link EntityInterceptor}`.willUpdate()`.
 *
 * @docsCategory configuration
 * @docsPage EntityInterceptor
 * @since 4.0.0
 */
export interface EntityInterceptorUpdateContext<T extends VendureEntity> {
    /**
     * @description
     * The entity as it is stored in the database before the update. It has every column of the
     * entity. A relation is only there when the saved entity also has it, and then it only has
     * the `id` of the related entity.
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
 * saved. It works for every entity, including the entities which plugins define.
 *
 * Each method returns nothing to let the change through, or a message to reject it. A rejection
 * throws a `UserInputError` with that message, so the transaction is rolled back and nothing
 * which the request wrote is saved. A few delete methods of Vendure core catch the error and
 * return a `NOT_DELETED` result with the message instead. The Entity Interceptors guide lists them.
 *
 * Interceptors are registered in `entityOptions.entityInterceptors`. Each one runs only for the
 * entities listed in its `entities` array, in the order the interceptors were registered, and the
 * first rejection stops the change.
 *
 * The `apiInput` of the {@link RequestContext} describes the GraphQL mutation which caused the
 * write. One mutation can write several entities, and each write gets the same `apiInput`. It is
 * `undefined` when no mutation caused the write, for example in a job.
 *
 * Interceptors only run for writes which happen inside a transaction that has a
 * {@link RequestContext}, as in every resolver which uses the {@link Transaction} decorator, or in
 * `TransactionalConnection.withTransaction()`. Every insert runs `willCreate()`. Updates and
 * deletions only run interceptors when they go through TypeORM's `save()`, `remove()` or
 * `softRemove()`, because TypeORM does not pass the entity to its subscribers for `update()`,
 * `delete()`, `increment()` or a QueryBuilder update or delete. The Entity Interceptors guide lists
 * the places where Vendure core writes entities in those ways.
 *
 * An entity which Vendure deletes by saving it with a `deletedAt` date, such as Product, calls
 * `willUpdate()` with `deletedAt` in `changedFields`. The Entity Interceptors guide lists which
 * entities are deleted this way.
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
 *
 * // In the VendureConfig, or in the `configuration` function of a plugin
 * config.entityOptions.entityInterceptors.push(new ExternalIdInterceptor());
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
     * The entities which this interceptor runs for. An entity matches when its class is one of
     * these classes. A subclass does not match its parent class, so to run for every kind of
     * Session, list both `AuthenticatedSession` and `AnonymousSession`.
     */
    entities: Array<Type<T>>;

    /**
     * @description
     * Called before a new entity is inserted. When it is inserted with `insert()`, `upsert()` or
     * the QueryBuilder, `entity` holds the inserted values rather than an instance of the class.
     */
    willCreate?(ctx: RequestContext, entity: T): Promise<void | string> | void | string;

    /**
     * @description
     * Called before an existing entity is updated. It is not called when a save changes nothing.
     */
    willUpdate?(
        ctx: RequestContext,
        entity: T,
        context: EntityInterceptorUpdateContext<T>,
    ): Promise<void | string> | void | string;

    /**
     * @description
     * Called before an entity is removed with `remove()` or `softRemove()`.
     */
    willDelete?(ctx: RequestContext, entity: T): Promise<void | string> | void | string;
}
