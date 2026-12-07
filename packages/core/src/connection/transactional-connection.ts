import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ID, Type } from '@vendure/common/lib/shared-types';
import {
    DataSource,
    DeleteResult,
    EntityManager,
    EntitySchema,
    FindManyOptions,
    FindOneOptions,
    FindOptionsRelations,
    FindOptionsWhere,
    IsNull,
    ObjectLiteral,
    ObjectType,
    QueryRunner,
    ReplicationMode,
    Repository,
    SelectQueryBuilder,
    UpdateResult,
} from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';

import { RequestContext } from '../api/common/request-context';
import { TransactionIsolationLevel } from '../api/decorators/transaction.decorator';
import {
    TRANSACTION_ISOLATION_LEVEL_KEY,
    TRANSACTION_MANAGER_KEY,
    TRANSACTION_NO_RETRY_KEY,
} from '../common/constants';
import { EntityNotFoundError, ForbiddenError, InternalServerError } from '../common/error/errors';
import { ChannelAware, Owned, SoftDeletable, StoreListed } from '../common/types/common-types';
import { EntityAccessControlStrategy } from '../config/auth/entity-access-control-strategy';
import { ConfigService } from '../config/config.service';
import { isStoreScopedCustomField } from '../config/custom-field/custom-field-types';
import { VendureEntity } from '../entity/base/base.entity';
import { getAssignmentScopeId } from '../entity/channel-assignment/assignment-scope-id';
import {
    getAssignmentScopeIdProperty,
    getChannelAssignmentEntities,
    LOADED_CHANNEL_ASSIGNMENT_PROPERTY,
    rowFilterSql,
} from '../entity/channel-assignment/channel-assignment-registry';
import {
    applyChannelCustomFields,
    assertChannelCustomFieldsWritable,
    persistChannelCustomFields,
} from '../entity/channel-assignment/channel-custom-fields';
import { restrictToChannel } from '../service/helpers/channel-assignment/store-catalog-membership';
import { getReadPoolId, isPoolScoped, restrictToPool } from '../service/helpers/utils/pool-scope';
import { getStoreScope, restrictToStore } from '../service/helpers/utils/store-scope';
import { joinTreeRelationsDynamically } from '../service/helpers/utils/tree-relations-qb-joiner';

import { getDatabaseType } from './database-type';
import { EntityInterceptorRunner } from './entity-interceptor-runner';
import { findOptionsArrayToObject } from './find-options-array-to-object';
import { findOptionsObjectToArray } from './find-options-object-to-array';
import { applyOwnerFilter } from './owner-filter';
import { readsSellerRowsOnly, restrictToSellerRows } from './seller-read-scope';
import { isPostgresDatabase } from './timezone-utils';
import { toTypeOrmFindOptions } from './to-typeorm-find-options';
import { TransactionWrapper } from './transaction-wrapper';
import { EntityOwner, GetEntityOrThrowOptions, VendureFindManyOptions, VendureFindOneOptions } from './types';

/**
 * The databases on which `lockRow()` takes a lock. SQLite and sql.js support no row locks, and run
 * every write on a single connection.
 */
const ROW_LOCKING_DB_TYPES: string[] = ['postgres', 'aurora-postgres', 'mysql', 'mariadb', 'aurora-mysql'];

/**
 * @description
 * Options for {@link TransactionalConnection}`.lockRow()`.
 *
 * @docsCategory data-access
 * @since 4.0.0
 */
export interface LockRowOptions {
    /**
     * @description
     * Only take the lock where the reads which follow it see what the previous lock holder
     * committed, which needs `READ COMMITTED`. Set this when the lock serializes a
     * read-modify-write: there, a writer which waited for the lock but still read its first
     * snapshot would overwrite the changes of the writer before it every time, which is worse than
     * not serializing at all.
     *
     * The lock is skipped on Aurora MySQL, whose TypeORM driver never applies an isolation level so
     * that it always runs at `REPEATABLE READ`, and in a transaction which runs at
     * `REPEATABLE READ`, whether through `entityOptions.transactionIsolationLevel` or the
     * `@Transaction()` decorator.
     *
     * @default false
     */
    requireReadCommitted?: boolean;
}

/**
 * Repository methods intercepted by the access control Proxy.
 * Hoisted to module level to avoid re-creating the Set on every getRepository() call.
 */
const ACCESS_CONTROL_INTERCEPTED_METHODS = new Set([
    'find',
    'findOne',
    'findOneOrFail',
    'findAndCount',
    'count',
]);

/**
 * SelectQueryBuilder terminal methods that execute SQL. When a QueryBuilder
 * is obtained via a Proxy-wrapped repository's `createQueryBuilder()`, these
 * methods are intercepted to apply access control before execution.
 */
const QB_TERMINAL_METHODS = new Set([
    'getMany',
    'getOne',
    'getOneOrFail',
    'getManyAndCount',
    'getCount',
    'getExists',
    'getRawMany',
    'getRawOne',
    'getRawAndEntities',
    'stream',
]);

/**
 * Repository read methods after which the Store-scoped custom fields of the loaded entities are
 * set on their `customFields` (see {@link applyChannelCustomFields}).
 */
const CHANNEL_CUSTOM_FIELDS_REPOSITORY_METHODS = new Set([
    'find',
    'findBy',
    'findOne',
    'findOneBy',
    'findOneOrFail',
    'findOneByOrFail',
    'findAndCount',
    'findAndCountBy',
]);

/**
 * SelectQueryBuilder methods which return entities, after which their Store-scoped custom fields
 * are set.
 */
const CHANNEL_CUSTOM_FIELDS_QB_METHODS = new Set([
    'getMany',
    'getOne',
    'getOneOrFail',
    'getManyAndCount',
    'getRawAndEntities',
]);

/**
 * @description
 * The TransactionalConnection is a wrapper around the TypeORM `Connection` object which works in conjunction
 * with the {@link Transaction} decorator to implement per-request transactions. All services which access the
 * database should use this class rather than the raw TypeORM connection, to ensure that db changes can be
 * easily wrapped in transactions when required.
 *
 * The service layer does not need to know about the scope of a transaction, as this is covered at the
 * API by the use of the `Transaction` decorator.
 *
 * @docsCategory data-access
 */
@Injectable()
export class TransactionalConnection {
    private hasStoreScopedCustomFields: boolean | undefined;
    private storeScopedEntities: Set<unknown> | undefined;

    constructor(
        @InjectDataSource() private dataSource: DataSource,
        private transactionWrapper: TransactionWrapper,
        private configService: ConfigService,
        private entityInterceptorRunner: EntityInterceptorRunner,
    ) {}

    /**
     * @description
     * The plain TypeORM Connection object. Should be used carefully as any operations
     * performed with this connection will not be performed within any outer
     * transactions.
     */
    get rawConnection(): DataSource {
        return this.dataSource;
    }

    /**
     * @description
     * Returns a TypeORM repository which is bound to any existing transactions. It is recommended to _always_ pass
     * the RequestContext argument when possible, otherwise the queries will be executed outside of any
     * ongoing transactions which have been started by the {@link Transaction} decorator.
     *
     * The `options` parameter allows specifying additional configurations, such as the `replicationMode`,
     * which determines whether the repository should interact with the master or replica database.
     *
     * @param ctx - The RequestContext, which ensures the repository is aware of any existing transactions.
     * @param target - The entity type or schema for which the repository is returned.
     * @param options - Additional options for configuring the repository, such as the `replicationMode`.
     *
     * @returns A TypeORM repository for the specified entity type.
     */
    getRepository<Entity extends ObjectLiteral>(
        ctx: RequestContext | undefined,
        target: ObjectType<Entity> | EntitySchema<Entity> | string,
        options?: {
            replicationMode?: ReplicationMode;
        },
    ): Repository<Entity> {
        if (ctx) {
            const transactionManager = this.getTransactionManager(ctx);
            let repo: Repository<Entity>;
            if (transactionManager) {
                repo = transactionManager.getRepository(target);
            } else if (ctx.replicationMode === 'master' || options?.replicationMode === 'master') {
                repo = this.dataSource.createQueryRunner('master').manager.getRepository(target);
            } else {
                repo = this.rawConnection.getRepository(target);
            }
            const strategy = this.configService.authOptions.entityAccessControlStrategy;
            if (strategy?.applyAccessControl && typeof target === 'function') {
                repo = this.wrapWithAccessControl(repo, target, ctx, strategy);
            }
            if (this.readsChannelCustomFields(target)) {
                repo = wrapWithChannelCustomFields(repo, ctx, this.getStoreScopedEntities());
            }
            return repo;
        }
        if (options?.replicationMode === 'master') {
            return this.dataSource.createQueryRunner(options.replicationMode).manager.getRepository(target);
        }
        return this.rawConnection.getRepository(target);
    }

    /**
     * @description
     * Updates every row of `target` which matches `where` with one UPDATE statement, as
     * `Repository.update()` does, but first calls `willUpdate()` of the {@link EntityInterceptor}s
     * of `target` for each row which the update changes. When `values` sets `deletedAt`, it calls
     * `willDelete()` instead.
     *
     * `Repository.update()` does not run interceptors. Use this method to write rows without
     * loading them, for example to set a flag on many rows, or to write a single column so that a
     * concurrent write of another column is not overwritten. The rows are only loaded when an
     * interceptor is registered for `target` and the write is made in a transaction.
     *
     * The rows are loaded without a lock, so a row which another transaction writes between the
     * load and the update can be changed without the interceptors seeing it. A relation which
     * `values` sets always counts as changed. To compare it with the stored value, set its
     * foreign key column instead, for example `{ shippingLineId: null }`. A value which is a
     * function, such as `() => 'count + 1'`, reaches the interceptors as that function, not as the
     * value the database computes.
     *
     * @example
     * ```ts
     * await this.connection.bulkUpdate(ctx, TaxCategory, { isDefault: true }, { isDefault: false });
     * ```
     *
     * @since 4.0.0
     */
    bulkUpdate<T extends ObjectLiteral>(
        ctx: RequestContext,
        target: ObjectType<T>,
        where: FindOptionsWhere<T>,
        values: QueryDeepPartialEntity<{ [P in keyof T]: T[P] | null }>,
    ): Promise<UpdateResult> {
        return this.entityInterceptorRunner.bulkUpdate(
            this.getRepositoryWithoutAccessControl(ctx, target),
            where,
            values as QueryDeepPartialEntity<T>,
        );
    }

    /**
     * @description
     * Adds `value` to the numeric column at `propertyPath` of every row of `target` which matches
     * `where`, with one UPDATE statement which computes the new value in the database, as
     * `Repository.increment()` does. The path can name an embedded column, such as
     * `customFields.points`. A negative `value` decrements. It first calls `willUpdate()` of the
     * {@link EntityInterceptor}s of `target` for each row, which gets the row with the new value.
     * A column which is `null` stays `null`.
     * The row is loaded without a lock, so the stored value can differ from that new value when
     * another transaction changes it at the same time.
     *
     * @since 4.0.0
     */
    bulkIncrement<T extends ObjectLiteral>(
        ctx: RequestContext,
        target: ObjectType<T>,
        where: FindOptionsWhere<T>,
        propertyPath: string,
        value: number,
    ): Promise<UpdateResult> {
        return this.entityInterceptorRunner.bulkIncrement(
            this.getRepositoryWithoutAccessControl(ctx, target),
            where,
            propertyPath,
            value,
        );
    }

    /**
     * @description
     * Deletes every row of `target` which matches `where` with one DELETE statement, as
     * `Repository.delete()` does, but first calls `willDelete()` of the {@link EntityInterceptor}s
     * of `target` for each row.
     *
     * @since 4.0.0
     */
    bulkDelete<T extends ObjectLiteral>(
        ctx: RequestContext,
        target: ObjectType<T>,
        where: FindOptionsWhere<T>,
    ): Promise<DeleteResult> {
        return this.entityInterceptorRunner.bulkDelete(
            this.getRepositoryWithoutAccessControl(ctx, target),
            where,
        );
    }

    /**
     * @description
     * Allows database operations to be wrapped in a transaction, ensuring that in the event of an error being
     * thrown at any point, the entire transaction will be rolled back and no changes will be saved.
     *
     * In the context of API requests, you should instead use the {@link Transaction} decorator on your resolver or
     * controller method.
     *
     * On the other hand, for code that does not run in the context of a GraphQL/REST request, this method
     * should be used to protect against non-atomic changes to the data which could leave your data in an
     * inconsistent state.
     *
     * Such situations include function processed by the JobQueue or stand-alone scripts which make use
     * of Vendure internal services.
     *
     * If there is already a {@link RequestContext} object available, you should pass it in as the first
     * argument in order to create transactional context as the copy. If not, omit the first argument and an empty
     * RequestContext object will be created, which is then used to propagate the transaction to
     * all inner method calls.
     *
     * @example
     * ```ts
     * private async transferCredit(outerCtx: RequestContext, fromId: ID, toId: ID, amount: number) {
     *   await this.connection.withTransaction(outerCtx, async ctx => {
     *     // Note you must not use `outerCtx` here, instead use `ctx`. Otherwise, this query
     *     // will be executed outside of transaction
     *     await this.giftCardService.updateCustomerCredit(ctx, fromId, -amount);
     *
     *     await this.connection.bulkUpdate(ctx, GiftCard, { id: fromId }, { transferred: true })
     *
     *     // If some intermediate logic here throws an Error,
     *     // then all DB transactions will be rolled back and neither Customer's
     *     // credit balance will have changed.
     *
     *     await this.giftCardService.updateCustomerCredit(ctx, toId, amount);
     *   })
     * }
     * ```
     *
     * @since 1.3.0
     */
    async withTransaction<T>(work: (ctx: RequestContext) => Promise<T>): Promise<T>;
    async withTransaction<T>(ctx: RequestContext, work: (ctx: RequestContext) => Promise<T>): Promise<T>;
    async withTransaction<T>(
        ctxOrWork: RequestContext | ((ctx: RequestContext) => Promise<T>),
        maybeWork?: (ctx: RequestContext) => Promise<T>,
    ): Promise<T> {
        let ctx: RequestContext;
        let work: (ctx: RequestContext) => Promise<T>;
        if (ctxOrWork instanceof RequestContext) {
            ctx = ctxOrWork;
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            work = maybeWork!;
        } else {
            ctx = RequestContext.empty();
            work = ctxOrWork;
        }
        return this.transactionWrapper.executeInTransaction(ctx, work, 'auto', undefined, this.rawConnection);
    }

    /**
     * @description
     * The isolation level Vendure starts transactions at when none is asked for: the configured
     * `entityOptions.transactionIsolationLevel`, then (with TypeORM v1) an `isolationLevel` set in
     * `dbConnectionOptions`, otherwise `READ COMMITTED` on MySQL and MariaDB, otherwise `undefined`,
     * meaning the database default. To run a TypeORM transaction of your own at this level, use
     * {@link TransactionalConnection}`.withRawTransaction()`.
     *
     * @since 4.0.0
     */
    getDefaultIsolationLevel(): TransactionIsolationLevel | undefined {
        return this.transactionWrapper.resolveIsolationLevel(undefined, this.rawConnection);
    }

    /**
     * @description
     * Runs `work` in a TypeORM transaction of its own, on a connection of its own, at the isolation
     * level of {@link TransactionalConnection}`.getDefaultIsolationLevel()`. Unlike
     * `withTransaction()`, it does not join the transaction of a RequestContext and is never
     * retried, so it suits background work such as job queue and scheduler bookkeeping.
     *
     * @example
     * ```ts
     * await this.connection.withRawTransaction(async manager => {
     *     const record = await manager.getRepository(MyRecord).findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
     *     // ...
     * });
     * ```
     *
     * @since 4.0.0
     */
    withRawTransaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
        const isolationLevel = this.getDefaultIsolationLevel();
        return isolationLevel
            ? this.rawConnection.transaction(isolationLevel, work)
            : this.rawConnection.transaction(work);
    }

    /**
     * @description
     * Manually start a transaction if one is not already in progress. This method should be used in
     * conjunction with the `'manual'` mode of the {@link Transaction} decorator. Without an
     * `isolationLevel`, it starts at {@link TransactionalConnection}`.getDefaultIsolationLevel()`.
     */
    async startTransaction(ctx: RequestContext, isolationLevel?: TransactionIsolationLevel) {
        const transactionManager = this.getTransactionManager(ctx);
        const queryRunner = transactionManager?.queryRunner;
        if (queryRunner?.isTransactionActive === false) {
            const level = this.transactionWrapper.resolveIsolationLevel(isolationLevel, this.rawConnection);
            await queryRunner.startTransaction(level);
            queryRunner.data[TRANSACTION_ISOLATION_LEVEL_KEY] = level;
        }
    }

    /**
     * @description
     * Manually commits any open transaction. Should be very rarely needed, since the {@link Transaction} decorator
     * and the internal TransactionInterceptor take care of this automatically. Use-cases include situations
     * in which the worker thread needs to access changes made in the current transaction, or when using the
     * Transaction decorator in manual mode.
     */
    async commitOpenTransaction(ctx: RequestContext) {
        const transactionManager = this.getTransactionManager(ctx);
        if (transactionManager?.queryRunner?.isTransactionActive) {
            await transactionManager.queryRunner.commitTransaction();
        }
    }

    /**
     * @description
     * Manually rolls back any open transaction. Should be very rarely needed, since the {@link Transaction} decorator
     * and the internal TransactionInterceptor take care of this automatically. Use-cases include when using the
     * Transaction decorator in manual mode.
     */
    async rollBackTransaction(ctx: RequestContext) {
        const transactionManager = this.getTransactionManager(ctx);
        if (transactionManager?.queryRunner?.isTransactionActive) {
            await transactionManager.queryRunner.rollbackTransaction();
        }
    }

    /**
     * @description
     * Takes a write lock on a single row, so that concurrent requests which want to modify the
     * same row are serialized rather than overwriting each other. The lock is held until the
     * surrounding transaction commits or rolls back.
     *
     * The lock is a standalone `SELECT ... FOR UPDATE` by primary key (`FOR NO KEY UPDATE` on
     * Postgres, which does not block inserts of rows referencing this one). It deliberately does not
     * load relations: locking a query which left-joins is rejected by Postgres, and making the
     * join inner to satisfy it would silently change which rows the query returns.
     *
     * Two conditions have to hold, and the call is a no-op otherwise:
     *
     * * The database must support row locking. SQLite and sql.js do not, but they are also
     *   single-connection, so the race a lock would prevent cannot occur on them.
     * * The context must already be inside a transaction. A lock taken in autocommit is released
     *   by the next statement and protects nothing, and this is what keeps read-only requests,
     *   which are not wrapped by the {@link Transaction} decorator, from taking locks at all.
     *
     * When several rows are locked in one request, always lock them in the same order across the
     * whole codebase, or two requests can deadlock by taking the same pair in opposite orders.
     * The lock order Vendure uses is:
     *
     * 1. Session
     * 2. User
     * 3. Order, several of them in ascending id order
     * 4. the rows an order operation goes on to lock: the Promotion of a coupon code, then StockLevels
     *    in ascending ProductVariant id order
     *
     * Reads which follow the lock only see what the previous lock holder committed under
     * `READ COMMITTED`. Under `REPEATABLE READ` they keep reading the transaction's first
     * snapshot. See `entityOptions.transactionIsolationLevel` and {@link LockRowOptions}.
     *
     * @since 4.0.0
     */
    async lockRow<T extends VendureEntity>(
        ctx: RequestContext,
        entityType: ObjectType<T>,
        id: ID,
        options?: LockRowOptions,
    ): Promise<void> {
        if (!ROW_LOCKING_DB_TYPES.includes(this.rawConnection.options.type)) {
            return;
        }
        const transactionManager = this.getTransactionManager(ctx);
        const queryRunner = transactionManager?.queryRunner;
        // A manager without an active transaction is a `@Transaction('manual')` context whose
        // transaction has not been started yet, or has already ended. TypeORM refuses a lock there.
        if (!transactionManager || !queryRunner?.isTransactionActive) {
            return;
        }
        if (options?.requireReadCommitted && !this.readsSeeCommitsAfterLock(queryRunner)) {
            return;
        }
        // The manager's own repository rather than `getRepository(ctx)`: an
        // EntityAccessControlStrategy could otherwise add joins, which would lock their rows too
        // (or be rejected by Postgres), or filters, which could leave the row unlocked.
        await transactionManager
            .getRepository(entityType)
            .createQueryBuilder('entity')
            .select('entity.id')
            // On Postgres, FOR NO KEY UPDATE: it serializes writers like FOR UPDATE, but does not
            // conflict with the FOR KEY SHARE lock an insert of a row referencing this one takes,
            // which a plain UPDATE of the row would not block either.
            .setLock(
                isPostgresDatabase(getDatabaseType(this.rawConnection))
                    ? 'for_no_key_update'
                    : 'pessimistic_write',
            )
            .where('entity.id = :id', { id })
            .getOne();
    }

    /**
     * Whether a read made after a row lock sees what the previous holder of the lock committed. See
     * {@link LockRowOptions}.
     */
    private readsSeeCommitsAfterLock(queryRunner: QueryRunner): boolean {
        const dbType = getDatabaseType(this.rawConnection);
        if (dbType === 'aurora-mysql') {
            return false;
        }
        // The level the transaction was started at, which TransactionWrapper and startTransaction()
        // record. It can differ from the default, e.g. with `@Transaction('auto', 'REPEATABLE READ')`.
        const level: TransactionIsolationLevel | undefined =
            TRANSACTION_ISOLATION_LEVEL_KEY in queryRunner.data
                ? queryRunner.data[TRANSACTION_ISOLATION_LEVEL_KEY]
                : this.getDefaultIsolationLevel();
        if (level) {
            return level !== 'REPEATABLE READ';
        }
        // The database default: REPEATABLE READ on InnoDB, READ COMMITTED elsewhere.
        return dbType !== 'mysql' && dbType !== 'mariadb';
    }

    /**
     * @description
     * Marks the current attempt of the transaction as not safe to retry.
     *
     * When the database rejects a transaction with a deadlock or a serialization failure,
     * Vendure rolls it back and runs the whole unit of work again. That is safe for database
     * writes, which the rollback discards, but not for work outside the database. Call this
     * before such work, for example a call to a payment provider, and a failure after it is
     * thrown instead of being retried. Vendure does this before calling the methods of a
     * {@link PaymentMethodHandler}, and a {@link FulfillmentHandler}'s `createFulfillment()` and
     * `onFulfillmentTransition()`. Other code, such as an {@link AuthenticationStrategy}'s
     * `authenticate()`, runs again on a retry unless it calls this.
     *
     * A no-op outside a transaction.
     *
     * @since 4.0.0
     */
    preventTransactionRetry(ctx: RequestContext): void {
        const queryRunner = this.getTransactionManager(ctx)?.queryRunner;
        if (queryRunner) {
            queryRunner.data[TRANSACTION_NO_RETRY_KEY] = true;
        }
    }

    /**
     * @description
     * Finds an entity of the given type by ID, or throws an `EntityNotFoundError` if none
     * is found.
     */
    async getEntityOrThrow<T extends VendureEntity>(
        ctx: RequestContext,
        entityType: Type<T>,
        id: ID,
        options: GetEntityOrThrowOptions<T> = {},
    ): Promise<T> {
        const { retries, retryDelay } = options;
        if (retries == null || retries <= 0) {
            return this.getEntityOrThrowInternal(ctx, entityType, id, options);
        } else {
            let err: any;
            const retriesInt = Math.ceil(retries);
            const delay = Math.ceil(Math.max(retryDelay || 25, 1));
            for (let attempt = 0; attempt < retriesInt; attempt++) {
                try {
                    const result = await this.getEntityOrThrowInternal(ctx, entityType, id, options);
                    return result;
                } catch (e: any) {
                    err = e;
                    if (attempt < retriesInt - 1) {
                        await new Promise(resolve => setTimeout(resolve, delay));
                    }
                }
            }
            throw err;
        }
    }

    private async getEntityOrThrowInternal<T extends VendureEntity>(
        ctx: RequestContext,
        entityType: Type<T>,
        id: ID,
        options: GetEntityOrThrowOptions = {},
    ): Promise<T> {
        let entity: T | undefined;
        // A Seller context may pass no Store (see getStoreIdOfRead()): the key alone scopes its read
        const sellerScoped = readsSellerRowsOnly(ctx) && ('channelId' in options || 'storeId' in options);
        const scoped =
            sellerScoped || [options.owners, options.channelId, options.storeId].some(o => o != null);
        if ([options.owners, options.channelId, options.storeId].filter(o => o != null).length > 1) {
            throw new InternalServerError(
                'getEntityOrThrow() takes only one of owners, channelId and storeId',
            );
        }
        if (sellerScoped && !options.owners) {
            const { channelId, storeId, ...optionsWithoutScope } = options;
            entity = await this.findOneOfSeller(ctx, entityType, id, optionsWithoutScope);
        } else if (options.owners) {
            const { owners, ...optionsWithoutOwners } = options;
            entity = await this.findOneOwnedBy(
                ctx,
                entityType as Type<T & Owned>,
                id,
                owners,
                optionsWithoutOwners,
            );
        } else if (options.storeId != null) {
            const { storeId, ...optionsWithoutStoreId } = options;
            entity = await this.findOneInStore(ctx, entityType, id, storeId, optionsWithoutStoreId);
        } else if (options.channelId != null) {
            const { channelId, ...optionsWithoutChannelId } = options;
            entity = await this.findOneInChannel(
                ctx,
                entityType as Type<T & ChannelAware>,
                id,
                options.channelId,
                optionsWithoutChannelId,
            );
        } else {
            const optionsWithId = {
                ...toTypeOrmFindOptions<T, GetEntityOrThrowOptions<T>>(options),
                where: {
                    ...(options.where || {}),
                    id,
                },
            } as FindOneOptions<T>;
            entity = await this.getRepository(ctx, entityType)
                .findOne(optionsWithId)
                .then(result => result ?? undefined);
        }
        if (!entity && readsSellerRowsOnly(ctx) && scoped) {
            // A Seller context reads only its own rows. Another owner's row which exists is
            // refused rather than reported missing, so that a change to it fails as forbidden.
            // A soft-deleted row is reported missing, as it is to any other context
            const softDeletable =
                this.rawConnection.getMetadata(entityType).findColumnsWithPropertyPath('deletedAt').length >
                0;
            const where = softDeletable && !options.includeSoftDeleted ? { id, deletedAt: IsNull() } : { id };
            const exists = await this.getRepository(ctx, entityType).exists({ where: where as any });
            if (exists) {
                throw new ForbiddenError();
            }
        }
        if (
            !entity ||
            (entity.hasOwnProperty('deletedAt') &&
                (entity as T & SoftDeletable).deletedAt !== null &&
                options.includeSoftDeleted !== true)
        ) {
            throw new EntityNotFoundError(entityType.name, id);
        }
        return entity;
    }

    /**
     * @description
     * Like the TypeOrm `Repository.findOne()` method, but limits the result to an entity in the
     * given Store: a {@link StoreAware} entity assigned to it, or a {@link StoreRecord} which
     * belongs to it. Product and Collection, whose `channels` relation is keyed by Store, are found
     * as `findOneInChannel()` finds them, since each Store has the id of the Channel it mirrors.
     * Throws an error for an entity which is not scoped to Stores.
     *
     * To scope a read to the active Store, pass `ctx.storeId`, which throws in a global context
     * without a Store.
     *
     * @since 4.0.0
     */
    async findOneInStore<T extends VendureEntity>(
        ctx: RequestContext,
        entity: Type<T>,
        id: ID,
        storeId: ID | undefined,
        options: VendureFindOneOptions<T> = {},
    ): Promise<T | undefined> {
        const scope = this.getStoreScopeOrThrow(entity);
        if (readsSellerRowsOnly(ctx)) {
            return this.findOneOfSeller(ctx, entity, id, options);
        }
        const inStoreId = scopeIdOf(storeId);
        if (scope === 'storeAssignment') {
            return await this.findOneInChannel<T & ChannelAware>(
                ctx,
                entity as Type<T & ChannelAware>,
                id,
                inStoreId,
                options as VendureFindOneOptions<T & ChannelAware>,
            );
        }
        const qb = this.getRepository(ctx, entity).createQueryBuilder('entity');
        this.setScopedQueryFindOptions(qb, entity, options);
        qb.andWhere('entity.id = :id', { id });
        restrictToStore(qb, scope, 'entity', inStoreId);
        return (await qb.getOne()) ?? undefined;
    }

    /**
     * @description
     * Like the TypeOrm `Repository.find()` method, but limits the results to entities in the given
     * Store, as {@link TransactionalConnection}`.findOneInStore()` does.
     *
     * @since 4.0.0
     */
    async findInStore<T extends VendureEntity>(
        ctx: RequestContext,
        entity: Type<T>,
        storeId: ID | undefined,
        options: VendureFindManyOptions<T> = {},
    ): Promise<T[]> {
        const scope = this.getStoreScopeOrThrow(entity);
        if (readsSellerRowsOnly(ctx)) {
            return this.findOfSeller(ctx, entity, options);
        }
        const inStoreId = scopeIdOf(storeId);
        if (scope === 'storeAssignment') {
            return await this.findInChannel<T & ChannelAware>(
                ctx,
                entity as Type<T & ChannelAware>,
                inStoreId,
                options as VendureFindManyOptions<T & ChannelAware>,
            );
        }
        const qb = this.getRepository(ctx, entity).createQueryBuilder('entity');
        this.setScopedQueryFindOptions(qb, entity, options);
        restrictToStore(qb, scope, 'entity', inStoreId);
        return await qb.getMany();
    }

    /**
     * @description
     * Like the TypeOrm `Repository.findOne()` method, but limits the result to a {@link PoolScoped}
     * entity, such as a Customer or a CustomerGroup, in the pool the context reads: the pool of
     * its Store, or every pool in a global context outside the Shop API. Throws an error for an
     * entity which is not pool-scoped.
     *
     * It limits by pool only. For an entity with Store links, a Store's administrators should also
     * see only the linked rows: use {@link restrictToVisibleInStore}.
     *
     * @example
     * ```ts
     * const account = await this.connection.findOneInPool(ctx, BuyerAccount, id);
     * ```
     *
     * @since 4.0.0
     */
    async findOneInPool<T extends VendureEntity>(
        ctx: RequestContext,
        entity: Type<T>,
        id: ID,
        options: VendureFindOneOptions<T> = {},
    ): Promise<T | undefined> {
        const qb = await this.poolScopedQuery(ctx, entity, options);
        qb.andWhere(`${qb.alias}.id = :id`, { id });
        return (await qb.getOne()) ?? undefined;
    }

    /**
     * @description
     * Like the TypeOrm `Repository.find()` method, but limits the results to {@link PoolScoped}
     * entities in the pool the context reads, as {@link TransactionalConnection}`.findOneInPool()`
     * does.
     *
     * @since 4.0.0
     */
    async findInPool<T extends VendureEntity>(
        ctx: RequestContext,
        entity: Type<T>,
        options: VendureFindManyOptions<T> = {},
    ): Promise<T[]> {
        const qb = await this.poolScopedQuery(ctx, entity, options);
        return await qb.getMany();
    }

    private async poolScopedQuery<T extends VendureEntity>(
        ctx: RequestContext,
        entity: Type<T>,
        options: VendureFindManyOptions<T>,
    ) {
        if (!isPoolScoped(this.rawConnection.getMetadata(entity))) {
            throw new InternalServerError(`${entity.name} is not PoolScoped`);
        }
        const qb = this.getRepository(ctx, entity).createQueryBuilder('entity');
        this.setScopedQueryFindOptions(qb, entity, options);
        if (readsSellerRowsOnly(ctx)) {
            restrictToSellerRows(qb, ctx);
            return qb;
        }
        const poolId = await getReadPoolId(ctx, this);
        if (poolId != null) {
            restrictToPool(qb, 'entity', poolId);
        }
        return qb;
    }

    private getStoreScopeOrThrow(entity: Type<any>) {
        const scope = getStoreScope(this.rawConnection.getMetadata(entity));
        if (!scope) {
            throw new InternalServerError(
                `${entity.name} is not scoped to Stores: it is neither StoreAware nor a StoreRecord`,
            );
        }
        return scope;
    }

    /**
     * @description
     * Like the TypeOrm `Repository.findOne()` method, but limits the results to
     * the given Channel.
     *
     * @deprecated Use `findOneInStore()` for an entity which is assigned to Stores, and
     * `findOneOwnedBy()` for an {@link Owned} entity. Channel is being replaced by Store, Market and
     * SalesChannel.
     */
    findOneInChannel<T extends StoreListed>(
        ctx: RequestContext,
        entity: Type<T>,
        id: ID,
        channelId: ID | undefined,
        options: VendureFindOneOptions<T> = {},
    ) {
        if (readsSellerRowsOnly(ctx)) {
            return this.findOneOfSeller(ctx, entity, id, options);
        }
        const qb = this.getRepository(ctx, entity).createQueryBuilder('entity');
        this.setScopedQueryFindOptions(qb, entity, options);

        qb.andWhere('entity.id = :id', { id });
        restrictToChannel(qb, entity, 'entity', scopeIdOf(channelId));

        return qb.getOne().then(result => {
            return result ?? undefined;
        });
    }

    /**
     * @description
     * Like the TypeOrm `Repository.find()` method, but limits the results to entities assigned to
     * the given Channel. Relations are loaded with separate queries (`relationLoadStrategy:
     * 'query'`), so a relation such as `channels` is loaded in full rather than limited to the
     * Channel, and eager relations of different entities are not multiplied in one result set.
     *
     * @deprecated Use `findInStore()` for an entity which is assigned to Stores. Channel is being
     * replaced by Store, Market and SalesChannel.
     *
     * @since 4.0.0
     */
    findInChannel<T extends StoreListed>(
        ctx: RequestContext,
        entity: Type<T>,
        channelId: ID | undefined,
        options: VendureFindManyOptions<T> = {},
    ): Promise<T[]> {
        if (readsSellerRowsOnly(ctx)) {
            return this.findOfSeller(ctx, entity, options);
        }
        const qb = this.getRepository(ctx, entity).createQueryBuilder('entity');
        this.setScopedQueryFindOptions(qb, entity, options);
        restrictToChannel(qb, entity, 'entity', scopeIdOf(channelId));
        return qb.getMany();
    }

    /**
     * @description
     * Like the TypeOrm `Repository.findByIds()` method, but limits the results to
     * the given Channel.
     *
     * @deprecated Use `findInStore()` with an `id` condition for an entity which is assigned to
     * Stores. Channel is being replaced by Store, Market and SalesChannel.
     */
    findByIdsInChannel<T extends ChannelAware | VendureEntity>(
        ctx: RequestContext,
        entity: Type<T>,
        ids: ID[],
        channelId: ID | undefined,
        options: VendureFindManyOptions<T>,
    ) {
        // the syntax described in https://github.com/typeorm/typeorm/issues/1239#issuecomment-366955628
        // breaks if the array is empty
        if (ids.length === 0) {
            return Promise.resolve([]);
        }

        const qb = this.getRepository(ctx, entity).createQueryBuilder('entity');
        this.setScopedQueryFindOptions(qb, entity, options);

        qb.andWhere('entity.id IN (:...ids)', { ids });
        if (readsSellerRowsOnly(ctx)) {
            restrictToSellerRows(qb, ctx);
        } else {
            restrictToChannel(qb, entity, 'entity', scopeIdOf(channelId));
        }

        return qb.getMany();
    }

    /**
     * @description
     * Like the TypeOrm `Repository.findOne()` method, but limits the result to an {@link Owned}
     * entity with one of the given owners. For example, the owners a Store admin may edit could be
     * `[{ kind: 'global' }, { kind: 'store', storeId }]`. No owners find nothing.
     *
     * @since 4.0.0
     */
    findOneOwnedBy<T extends Owned & VendureEntity>(
        ctx: RequestContext,
        entity: Type<T>,
        id: ID,
        owners: readonly EntityOwner[],
        options: VendureFindOneOptions<T> = {},
    ): Promise<T | undefined> {
        const qb = this.getRepository(ctx, entity).createQueryBuilder('entity');
        this.setScopedQueryFindOptions(qb, entity, options);
        qb.andWhere('entity.id = :id', { id });
        applyOwnerFilter(qb, owners, 'entity');
        if (readsSellerRowsOnly(ctx)) {
            restrictToSellerRows(qb, ctx);
        }
        return qb.getOne().then(result => result ?? undefined);
    }

    /**
     * @description
     * Like the TypeOrm `Repository.find()` method, but limits the results to {@link Owned}
     * entities with any of the given owners. No owners find nothing.
     *
     * @since 4.0.0
     */
    findOwnedBy<T extends Owned & VendureEntity>(
        ctx: RequestContext,
        entity: Type<T>,
        owners: readonly EntityOwner[],
        options: VendureFindManyOptions<T> = {},
    ): Promise<T[]> {
        const qb = this.getRepository(ctx, entity).createQueryBuilder('entity');
        this.setScopedQueryFindOptions(qb, entity, options);
        applyOwnerFilter(qb, owners, 'entity');
        if (readsSellerRowsOnly(ctx)) {
            restrictToSellerRows(qb, ctx);
        }
        return qb.getMany();
    }

    /**
     * The Store-scoped reads of a Seller context: the Seller's own rows, whatever Store or Channel
     * the caller names (see {@link restrictToSellerRows}).
     */
    private findOneOfSeller<T extends ObjectLiteral>(
        ctx: RequestContext,
        entity: Type<T>,
        id: ID,
        options: VendureFindOneOptions<T>,
    ): Promise<T | undefined> {
        const qb = this.getRepository(ctx, entity).createQueryBuilder('entity');
        this.setScopedQueryFindOptions(qb, entity, options);
        qb.andWhere('entity.id = :id', { id });
        return restrictToSellerRows(qb, ctx)
            ? qb.getOne().then(result => result ?? undefined)
            : Promise.resolve(undefined);
    }

    private findOfSeller<T extends ObjectLiteral>(
        ctx: RequestContext,
        entity: Type<T>,
        options: VendureFindManyOptions<T>,
    ): Promise<T[]> {
        const qb = this.getRepository(ctx, entity).createQueryBuilder('entity');
        this.setScopedQueryFindOptions(qb, entity, options);
        return restrictToSellerRows(qb, ctx) ? qb.getMany() : Promise.resolve([]);
    }

    /**
     * Sets the find options of the `*InStore()`, `*InChannel()` and `*OwnedBy()` queries. Relations
     * of the 'collection' tree are joined separately, so that they are not joined twice, and the other
     * relations are loaded with separate queries (`relationLoadStrategy: 'query'`) for performance.
     */
    private setScopedQueryFindOptions<T extends ObjectLiteral>(
        qb: SelectQueryBuilder<T>,
        entity: Type<T>,
        options: VendureFindManyOptions<T>,
    ) {
        const findOptions = toTypeOrmFindOptions<T, VendureFindManyOptions<T>>(options);
        if (findOptions.relations && Object.keys(findOptions.relations).length > 0) {
            const joinedRelations = joinTreeRelationsDynamically(
                qb as unknown as SelectQueryBuilder<VendureEntity>,
                entity as unknown as Type<VendureEntity>,
                findOptions.relations as FindOptionsRelations<VendureEntity>,
            );
            findOptions.relations = findOptionsArrayToObject<T>(
                findOptionsObjectToArray(findOptions.relations).filter(
                    relationPath => !joinedRelations.has(relationPath),
                ),
            );
        }
        qb.setFindOptions({
            relationLoadStrategy: 'query',
            ...findOptions,
        });
    }

    private wrapWithAccessControl<Entity extends ObjectLiteral>(
        repo: Repository<Entity>,
        target: ObjectType<Entity>,
        ctx: RequestContext,
        strategy: EntityAccessControlStrategy,
    ): Repository<Entity> {
        return new Proxy(repo, {
            get(obj, prop, receiver) {
                if (prop === 'createQueryBuilder') {
                    return (...args: any[]) => {
                        const qb = obj.createQueryBuilder(...args);
                        return wrapQueryBuilder(qb, target, ctx, strategy);
                    };
                }
                if (typeof prop === 'string' && ACCESS_CONTROL_INTERCEPTED_METHODS.has(prop)) {
                    return (options: FindOneOptions<Entity> | FindManyOptions<Entity> = {}) => {
                        const alias = obj.metadata.name;
                        const qb = obj.createQueryBuilder(alias);
                        qb.setFindOptions(options);
                        strategy.applyAccessControl?.(qb as SelectQueryBuilder<any>, target as any, ctx);
                        switch (prop) {
                            case 'find':
                                return qb.getMany();
                            case 'findOne': {
                                if (!(options as FindOneOptions<Entity>).where) {
                                    return Promise.resolve(null);
                                }
                                return qb.getOne();
                            }
                            case 'findOneOrFail': {
                                return qb.getOneOrFail();
                            }
                            case 'findAndCount':
                                return qb.getManyAndCount();
                            case 'count':
                                return qb.getCount();
                            default:
                                return qb.getMany();
                        }
                    };
                }
                return Reflect.get(obj, prop, receiver);
            },
        });
    }

    /**
     * Whether reads of the given entity type should set the Store-scoped custom fields of the
     * loaded entities: only when some entity has Store-scoped custom fields, and not for the
     * channel assignment entities themselves, which hold those values.
     */
    private readsChannelCustomFields(target: unknown): boolean {
        if (this.hasStoreScopedCustomFields === undefined) {
            this.hasStoreScopedCustomFields = Object.values(this.configService.customFields ?? {}).some(
                fields => fields?.some(isStoreScopedCustomField),
            );
        }
        return (
            this.hasStoreScopedCustomFields &&
            !(typeof target === 'function' && getChannelAssignmentEntities().has(target as Type<any>))
        );
    }

    /**
     * The entity types which have Store-scoped custom fields.
     */
    private getStoreScopedEntities(): Set<unknown> {
        if (!this.storeScopedEntities) {
            const names = new Set(
                Object.entries(this.configService.customFields ?? {})
                    .filter(([, fields]) => fields?.some(isStoreScopedCustomField))
                    .map(([name]) => name),
            );
            this.storeScopedEntities = new Set(
                this.dataSource.entityMetadatas.filter(m => names.has(m.name)).map(m => m.target),
            );
        }
        return this.storeScopedEntities;
    }

    private getRepositoryWithoutAccessControl<T extends ObjectLiteral>(
        ctx: RequestContext,
        target: ObjectType<T>,
    ): Repository<T> {
        return (this.getTransactionManager(ctx) ?? this.rawConnection.manager).getRepository(target);
    }

    private getTransactionManager(ctx: RequestContext): EntityManager | undefined {
        return (ctx as any)[TRANSACTION_MANAGER_KEY];
    }
}

/**
 * Wraps a SelectQueryBuilder so that `applyAccessControl` is called
 * before any terminal method (getMany, getOne, etc.) executes.
 *
 * Uses an `applied` flag to ensure ACL is applied exactly once,
 * even if terminal methods call each other internally (e.g.
 * getOneOrFail → getOne → getRawAndEntities).
 */
function wrapQueryBuilder<Entity extends ObjectLiteral>(
    qb: SelectQueryBuilder<Entity>,
    entityType: ObjectType<Entity>,
    ctx: RequestContext,
    strategy: EntityAccessControlStrategy,
): SelectQueryBuilder<Entity> {
    let applied = false;
    return new Proxy(qb, {
        get(obj, prop, receiver) {
            if (typeof prop === 'string' && QB_TERMINAL_METHODS.has(prop)) {
                return (...args: any[]) => {
                    if (!applied) {
                        strategy.applyAccessControl?.(obj as SelectQueryBuilder<any>, entityType as any, ctx);
                        applied = true;
                    }
                    return (obj as any)[prop](...args);
                };
            }
            return Reflect.get(obj, prop, receiver);
        },
    });
}

/**
 * Wraps a repository so that the entities loaded by its reads, and by the reads of its
 * QueryBuilders, get the values of their Store-scoped custom fields in the Store of `ctx` on
 * their `customFields` object. See `ChannelAssignmentService.applyChannelCustomFields()`.
 *
 * If the repository's entity has Store-scoped custom fields, its reads join the entity's
 * assignment row in that Store (for entities with Channel assignment rows, the Channel), so that
 * only entities loaded as relations take a query, and `save()` writes the Store-scoped values
 * changed on the saved entities to that Store (see
 * `ChannelAssignmentService.persistChannelCustomFields()`). A context without a Store reads `null`,
 * and `save()` throws if a Store-scoped value changed.
 */
function wrapWithChannelCustomFields<Entity extends ObjectLiteral>(
    repo: Repository<Entity>,
    ctx: RequestContext,
    storeScopedEntities: Set<unknown>,
): Repository<Entity> {
    const hasStoreScopedFields = storeScopedEntities.has(repo.metadata.target);
    // Without a Store (or Channel) in the context, reads get null and a changed value throws on save()
    const joinsAssignment =
        hasStoreScopedFields && getStoreScopedValuesRow(ctx, repo.metadata.target) !== undefined;
    return new Proxy(repo, {
        get(obj, prop, receiver) {
            if (prop === 'createQueryBuilder') {
                return (...args: any[]) =>
                    wrapQueryBuilderWithChannelCustomFields(
                        (obj as any).createQueryBuilder(...args),
                        ctx,
                        storeScopedEntities,
                    );
            }
            if (prop === 'save' && hasStoreScopedFields) {
                // Writes the Store-scoped values changed on the saved entities to the ctx Store
                return async (...args: any[]) => {
                    // Before the save, so that a save without a Store writes nothing
                    assertChannelCustomFieldsWritable(ctx, args[0], obj.metadata.target);
                    const result = await (obj as any).save(...args);
                    await persistChannelCustomFields(ctx, result, obj.metadata.target);
                    return result;
                };
            }
            if (typeof prop === 'string' && CHANNEL_CUSTOM_FIELDS_REPOSITORY_METHODS.has(prop)) {
                if (joinsAssignment) {
                    // Run the read as a QueryBuilder query, which joins the assignment row
                    return (options: any = {}) => {
                        const byWhere = prop.endsWith('By') || prop === 'findOneByOrFail';
                        let findOptions = byWhere ? { where: options } : options;
                        if (prop.startsWith('findOne')) {
                            // As TypeORM's findOne()
                            if (!findOptions.where) {
                                return Promise.reject(
                                    new Error(
                                        'You must provide selection conditions in order to find a single row.',
                                    ),
                                );
                            }
                            findOptions = { ...findOptions, take: 1 };
                        }
                        const qb = wrapQueryBuilderWithChannelCustomFields(
                            (obj as any).createQueryBuilder(obj.metadata.name),
                            ctx,
                            storeScopedEntities,
                        );
                        qb.setFindOptions(findOptions);
                        if (prop === 'findOneOrFail' || prop === 'findOneByOrFail') {
                            return qb.getOneOrFail();
                        }
                        if (prop.startsWith('findOne')) {
                            return qb.getOne();
                        }
                        if (prop.startsWith('findAndCount')) {
                            return qb.getManyAndCount();
                        }
                        return qb.getMany();
                    };
                }
                return async (...args: any[]) => {
                    const result = await (obj as any)[prop](...args);
                    await applyChannelCustomFields(ctx, result);
                    return result;
                };
            }
            return Reflect.get(obj, prop, receiver);
        },
    });
}

function wrapQueryBuilderWithChannelCustomFields<Entity extends ObjectLiteral>(
    qb: SelectQueryBuilder<Entity>,
    ctx: RequestContext,
    storeScopedEntities: Set<unknown>,
): SelectQueryBuilder<Entity> {
    return new Proxy(qb, {
        get(obj, prop, receiver) {
            if (typeof prop === 'string' && CHANNEL_CUSTOM_FIELDS_QB_METHODS.has(prop)) {
                return async (...args: any[]) => {
                    joinChannelAssignment(obj, ctx, storeScopedEntities);
                    const result = await (obj as any)[prop](...args);
                    await applyChannelCustomFields(ctx, result);
                    return result;
                };
            }
            return Reflect.get(obj, prop, receiver);
        },
    });
}

/**
 * If the main entity of the query has Store-scoped custom fields, joins its assignment row in the
 * Channel of `ctx`, unless the query already loads it (the ListQueryBuilder's
 * `loadChannelAssignment` option).
 *
 * Queries with a lock or a GROUP BY are left as they are: Postgres rejects `FOR UPDATE` on the
 * nullable side of an outer join, and the joined columns are not in the GROUP BY. The rows of their
 * entities are loaded by a separate query instead (see `applyChannelCustomFields()`).
 */
function joinChannelAssignment(
    qb: SelectQueryBuilder<any>,
    ctx: RequestContext,
    storeScopedEntities: Set<unknown>,
) {
    const mainAlias = qb.expressionMap.mainAlias;
    if (
        !mainAlias?.hasMetadata ||
        qb.expressionMap.lockMode ||
        // A lock given in the find options of setFindOptions() is only applied when the query runs
        (qb as any).findOptions?.lock ||
        qb.expressionMap.groupBys.length
    ) {
        return;
    }
    const target = mainAlias.metadata.target;
    const property = `${mainAlias.name}.${LOADED_CHANNEL_ASSIGNMENT_PROPERTY}`;
    if (
        !storeScopedEntities.has(target) ||
        qb.expressionMap.joinAttributes.some(join => join.mapToProperty === property)
    ) {
        return;
    }
    const assignment = getStoreScopedValuesRow(ctx, target);
    if (!assignment) {
        return;
    }
    const { assignmentTarget, options, scopeColumn, scopeId } = assignment;
    const alias = `${mainAlias.name}__channelAssignment`;
    qb.leftJoinAndMapOne(
        property,
        assignmentTarget,
        alias,
        `${alias}.${options.entityProperty}Id = ${mainAlias.name}.id AND ${alias}.${scopeColumn} = :${alias}ScopeId` +
            rowFilterSql(options, alias),
        { [`${alias}ScopeId`]: scopeId },
    );
}

/**
 * The assignment entity whose row holds the Store-scoped custom field values of `target` in the
 * context, and the id of that row's Store (or Channel). `undefined` if `target` has no assignment
 * entity, or the context has no Store (or Channel) to read the values of.
 */
function getStoreScopedValuesRow(ctx: RequestContext, target: unknown) {
    const assignment = Array.from(getChannelAssignmentEntities()).find(
        ([, options]) => options.entity() === target,
    );
    if (!assignment) {
        return undefined;
    }
    const [assignmentTarget, options] = assignment;
    const scopeColumn = getAssignmentScopeIdProperty(options);
    const scopeId = getAssignmentScopeId(ctx, scopeColumn);
    return scopeId == null ? undefined : { assignmentTarget, options, scopeColumn, scopeId };
}

/**
 * A Store or Channel id, which a Seller context may leave out (see `getStoreIdOfRead()`): its reads
 * are limited to its Seller's rows before the id is read. Elsewhere it is passed on as before: a
 * context without a Channel id, such as one made by `RequestContext.empty()`, has none either.
 */
function scopeIdOf(id: ID | undefined): ID {
    return id as ID;
}
