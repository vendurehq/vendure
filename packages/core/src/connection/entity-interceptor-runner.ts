import { Injectable } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import {
    DeepPartial,
    EntityManager,
    EntityMetadata,
    FindOptionsWhere,
    ObjectLiteral,
    ObjectType,
    QueryRunner,
    Repository,
    UpdateOptions,
} from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { OrmUtils } from 'typeorm/util/OrmUtils';

import { RequestContext } from '../api/common/request-context';
import { EntityInterceptorRejection } from '../common/error/errors';
import { SoftDeletable } from '../common/types/common-types';
import { ConfigService } from '../config/config.service';
import { EntityInterceptor, EntityInterceptorContext } from '../config/entity/entity-interceptor';
import { Logger } from '../config/logger/vendure-logger';
import { VendureEntity } from '../entity/base/base.entity';

import { TransactionWrapper } from './transaction-wrapper';

const loggerCtx = 'EntityInterceptor';

type EntityTarget = EntityMetadata['target'];
type EntityClass = Exclude<EntityTarget, string>;
type BulkWrite = 'update' | 'delete';
type Write = 'insert' | BulkWrite;

type WriteCriteria<T extends ObjectLiteral> = Parameters<Repository<T>['update']>[0];

/**
 * Runs the {@link EntityInterceptor}s for the writes of a transaction which has a RequestContext:
 * for the writes which TypeORM passes to the EntityInterceptorSubscriber, and for the bulk writes
 * of the repositories which `TransactionalConnection.getRepository(ctx, entity)` returns, which load
 * the affected rows first.
 */
@Injectable()
export class EntityInterceptorRunner {
    private readonly interceptedBulkWrite = new AsyncLocalStorage<true>();
    private readonly warnedWrites = new Set<string>();

    constructor(
        private configService: ConfigService,
        private transactionWrapper: TransactionWrapper,
    ) {}

    willCreate(queryRunner: QueryRunner | undefined, target: EntityTarget, entity: ObjectLiteral) {
        return this.run(queryRunner, target, (interceptor, ctx, context) =>
            interceptor.willCreate?.(ctx, entity as VendureEntity, context),
        );
    }

    /**
     * Calls `willDelete()` instead of `willUpdate()` when the update sets `deletedAt`, which is how
     * Vendure deletes an entity such as a Product.
     */
    willUpdate(
        queryRunner: QueryRunner | undefined,
        target: EntityTarget,
        entity: ObjectLiteral,
        before: ObjectLiteral,
        changedFields: string[],
    ) {
        const isSoftDelete =
            changedFields.includes('deletedAt') && (entity as Partial<SoftDeletable>).deletedAt != null;
        return this.run(queryRunner, target, (interceptor, ctx, context) =>
            isSoftDelete
                ? interceptor.willDelete?.(ctx, entity as VendureEntity, context)
                : interceptor.willUpdate?.(ctx, entity as VendureEntity, {
                      ...context,
                      before,
                      changedFields,
                  }),
        );
    }

    willDelete(queryRunner: QueryRunner | undefined, target: EntityTarget, entity: ObjectLiteral) {
        return this.run(queryRunner, target, (interceptor, ctx, context) =>
            interceptor.willDelete?.(ctx, entity as VendureEntity, context),
        );
    }

    /**
     * Calls `willDelete()` for the row with the id, which is loaded first. TypeORM passes only the id
     * of a row which save() deletes because it was removed from a relation with
     * `orphanedRowAction: 'delete'`.
     */
    async willDeleteById(manager: EntityManager, target: EntityTarget, id: ObjectLiteral) {
        if (!this.isIntercepted(manager.queryRunner, target)) {
            return;
        }
        const row = await manager.findOne(target, {
            where: id,
            withDeleted: true,
            loadEagerRelations: false,
        });
        if (row) {
            await this.willDelete(manager.queryRunner, row.constructor, row);
        }
    }

    /**
     * Returns the repository with its `update()`, `updateAll()`, `delete()`, `deleteAll()`,
     * `softDelete()`, `increment()` and `decrement()` run through the interceptors. TypeORM gives a subscriber no rows for these
     * writes, so the rows are loaded first.
     */
    wrapRepository<T extends ObjectLiteral>(repository: Repository<T>): Repository<T> {
        return new Proxy(repository, {
            get: (target, prop, receiver) => {
                switch (prop) {
                    case 'update':
                        return (
                            criteria: WriteCriteria<T>,
                            values: QueryDeepPartialEntity<T>,
                            ...rest: [options?: UpdateOptions]
                        ) =>
                            this.intercepted(
                                () => this.runUpdateHooks(target, criteria, () => values as DeepPartial<T>),
                                () => target.update(criteria, values, ...rest),
                            );
                    case 'updateAll':
                        return (values: QueryDeepPartialEntity<T>, ...rest: [options?: UpdateOptions]) =>
                            this.intercepted(
                                () => this.runUpdateHooks(target, {}, () => values as DeepPartial<T>),
                                () => target.updateAll(values, ...rest),
                            );
                    case 'delete':
                    case 'softDelete':
                        return (criteria: WriteCriteria<T>) =>
                            this.intercepted(
                                () => this.runDeleteHooks(target, criteria),
                                () => target[prop](criteria),
                            );
                    case 'deleteAll':
                        return () =>
                            this.intercepted(
                                () => this.runDeleteHooks(target, {}),
                                () => target.deleteAll(),
                            );
                    case 'increment':
                    case 'decrement': {
                        const sign = prop === 'increment' ? 1 : -1;
                        return (where: FindOptionsWhere<T>, propertyPath: string, value: number | string) =>
                            this.intercepted(
                                () =>
                                    this.runIncrementHooks(target, where, propertyPath, sign * Number(value)),
                                () => target[prop](where, propertyPath, value),
                            );
                    }
                    default:
                        return Reflect.get(target, prop, receiver);
                }
            },
        });
    }

    private async intercepted<R>(runHooks: () => Promise<void>, write: () => Promise<R>): Promise<R> {
        await runHooks();
        return this.interceptedBulkWrite.run(true, write);
    }

    private async runIncrementHooks<T extends ObjectLiteral>(
        repository: Repository<T>,
        where: FindOptionsWhere<T>,
        propertyPath: string,
        value: number,
    ) {
        const column = repository.metadata.findColumnWithPropertyPath(propertyPath);
        if (column) {
            await this.runUpdateHooks(repository, where, before => {
                const stored = column.getEntityValue(before);
                return column.createValueMap(
                    stored == null ? null : Number(stored) + value,
                ) as DeepPartial<T>;
            });
        }
    }

    private async runDeleteHooks<T extends ObjectLiteral>(
        repository: Repository<T>,
        criteria: WriteCriteria<T>,
    ) {
        const { queryRunner } = repository.manager;
        if (!this.isIntercepted(queryRunner, repository.metadata.target)) {
            return;
        }
        for (const row of await repository.find({
            where: toWhere(repository.metadata, criteria),
            withDeleted: true,
            loadEagerRelations: false,
        })) {
            await this.willDelete(queryRunner, row.constructor, row);
        }
    }

    /**
     * Logs a warning, once per entity and kind of write, for a bulk update or delete which skips
     * the interceptors that are registered for its entity.
     */
    warnOfSkippedBulkWrite(queryRunner: QueryRunner | undefined, target: EntityTarget, write: BulkWrite) {
        if (this.interceptedBulkWrite.getStore() || !this.isIntercepted(queryRunner, target)) {
            return;
        }
        this.warnOnce(
            `${target.name}:${write}`,
            `A bulk ${write} of ${target.name} skipped its EntityInterceptors. Write through the repository ` +
                'which TransactionalConnection.getRepository(ctx, entity) returns to run them.',
        );
    }

    /**
     * Logs a warning, once per entity and kind of write, for a write which is made while the work of
     * a transaction runs, but outside that transaction, and so skips the interceptors that are
     * registered for its entity.
     */
    warnOfWriteOutsideTransaction(queryRunner: QueryRunner | undefined, target: EntityTarget, write: Write) {
        const transaction = this.transactionWrapper.getTransactionOfRunningWork();
        if (!transaction || transaction.queryRunner === queryRunner || !this.isWatched(target)) {
            return;
        }
        this.warnOnce(
            `${target.name}:${write}:outside`,
            `${target.name} ${write} ran outside the transaction of its request and skipped its ` +
                'EntityInterceptors. Write with the RequestContext of the request, or with one which ' +
                'RequestContextService.create() made with its ctx option, to run them.',
        );
    }

    private warnOnce(key: string, message: string) {
        if (this.warnedWrites.has(key)) {
            return;
        }
        this.warnedWrites.add(key);
        Logger.warn(message, loggerCtx);
    }

    private async runUpdateHooks<T extends ObjectLiteral>(
        repository: Repository<T>,
        criteria: WriteCriteria<T>,
        getValues: (before: T) => DeepPartial<T>,
    ) {
        const { manager } = repository;
        if (!this.isIntercepted(manager.queryRunner, repository.metadata.target)) {
            return;
        }
        for (const before of await repository.find({
            where: toWhere(repository.metadata, criteria),
            withDeleted: true,
            loadEagerRelations: false,
        })) {
            const rowClass = before.constructor as ObjectType<T>;
            const values = getValues(before);
            const changedFields = getChangedFields(manager.connection.getMetadata(rowClass), before, values);
            if (changedFields.length) {
                const entity = manager.merge(rowClass, manager.create(rowClass), before, values);
                await this.willUpdate(manager.queryRunner, rowClass, entity, before, changedFields);
            }
        }
    }

    /**
     * Whether a write of the table of `target` in the query runner runs interceptors: it is made
     * while the work of a transaction runs, and the table is watched.
     */
    private isIntercepted(queryRunner: QueryRunner | undefined, target: EntityTarget): target is EntityClass {
        return !!this.transactionWrapper.getRunningTransaction(queryRunner) && this.isWatched(target);
    }

    /**
     * Whether an interceptor lists `tableClass`, a parent class or a subclass of it. A subclass
     * counts because a write to the table of a parent class, such as `Session`, also writes the rows
     * of its subclasses.
     */
    private isWatched(tableClass: EntityTarget): tableClass is EntityClass {
        return (
            typeof tableClass === 'function' &&
            this.configService.entityOptions.entityInterceptors.some(interceptor =>
                interceptor.entities.some(
                    entityType =>
                        entityType === tableClass ||
                        entityType.isPrototypeOf(tableClass) ||
                        tableClass.isPrototypeOf(entityType),
                ),
            )
        );
    }

    /**
     * The interceptors whose hooks run for a row of `rowClass`: the ones which list it or a parent
     * class of it.
     */
    private hooksFor(rowClass: EntityTarget): EntityInterceptor[] {
        if (typeof rowClass !== 'function') {
            return [];
        }
        return this.configService.entityOptions.entityInterceptors.filter(interceptor =>
            interceptor.entities.some(
                entityType => entityType === rowClass || entityType.isPrototypeOf(rowClass),
            ),
        );
    }

    private async run(
        queryRunner: QueryRunner | undefined,
        target: EntityTarget,
        callHook: (
            interceptor: EntityInterceptor,
            ctx: RequestContext,
            context: EntityInterceptorContext,
        ) => Promise<void | string> | void | string,
    ) {
        const transaction = this.transactionWrapper.getRunningTransaction(queryRunner);
        if (!transaction) {
            return;
        }
        const { ctx, apiInput } = transaction;
        for (const interceptor of this.hooksFor(target)) {
            const rejection = await callHook(interceptor, ctx, { apiInput });
            if (rejection) {
                transaction.rejection = new EntityInterceptorRejection(rejection);
                throw transaction.rejection;
            }
        }
    }
}

function toWhere<T extends ObjectLiteral>(
    metadata: EntityMetadata,
    criteria: WriteCriteria<T>,
): FindOptionsWhere<T> | Array<FindOptionsWhere<T>> {
    return OrmUtils.isPrimitiveCriteria(criteria)
        ? [criteria].flat().map(id => metadata.ensureEntityIdMap(id) as FindOptionsWhere<T>)
        : (criteria as FindOptionsWhere<T> | Array<FindOptionsWhere<T>>);
}

function getChangedFields(metadata: EntityMetadata, before: ObjectLiteral, values: ObjectLiteral): string[] {
    const changedColumns = metadata.columns.filter(column => {
        const value = column.getEntityValue(values);
        return (
            !column.isVirtual &&
            value !== undefined &&
            !isDeepStrictEqual(value, column.getEntityValue(before))
        );
    });
    const changedRelations = metadata.relationsWithJoinColumns.filter(
        relation => relation.getEntityValue(values) !== undefined,
    );
    return [...changedColumns, ...changedRelations].map(field => field.propertyPath);
}
