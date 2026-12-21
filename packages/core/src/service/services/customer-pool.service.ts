import { Injectable } from '@nestjs/common';
import {
    CreateCustomerPoolInput,
    DeletionResponse,
    DeletionResult,
    UpdateCustomerPoolInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { CacheService } from '../../cache/cache.service';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { DEFAULT_CUSTOMER_POOL_CODE } from '../../common/constants';
import { UserInputError } from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import { ListQueryOptions } from '../../common/types/common-types';
import { assertFound } from '../../common/utils';
import { isPoolScoped } from '../../connection/scope/pool-scope';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { CustomerPool } from '../../entity/customer-pool/customer-pool.entity';
import { Store } from '../../entity/store/store.entity';
import { EventBus } from '../../event-bus/event-bus';
import { CustomerPoolEvent } from '../../event-bus/events/customer-pool-event';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { assertGlobalContext } from '../helpers/utils/assert-global-context';
import { isUniqueConstraintViolationError } from '../helpers/utils/db-errors';

const POOL_COUNT_CACHE_KEY = 'CustomerPoolService.count';
const POOL_COUNT_CACHE_TTL_MS = 60_000;

/**
 * @description
 * Contains methods relating to {@link CustomerPool} entities.
 *
 * CustomerPools are shared by Stores, so the methods which list, create, change or delete pools
 * throw a `ForbiddenError` unless the RequestContext is global (see `RequestContext.isGlobal`).
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
@Instrument()
export class CustomerPoolService {
    constructor(
        private connection: TransactionalConnection,
        private listQueryBuilder: ListQueryBuilder,
        private eventBus: EventBus,
        private cacheService: CacheService,
        private requestContextCache: RequestContextCacheService,
    ) {}

    /**
     * @description
     * Returns the CustomerPool of a Customer, or of another pool-scoped entity, by the pool's id.
     * Unlike `findOne()`, it does not need a global context: whoever can read the Customer can
     * read its pool. Each pool is loaded once per request.
     */
    async findOneForPoolScoped(ctx: RequestContext, poolId: ID): Promise<CustomerPool> {
        return this.requestContextCache.get(ctx, `CustomerPoolService.findOneForPoolScoped.${poolId}`, () =>
            this.connection.getEntityOrThrow(ctx, CustomerPool, poolId),
        );
    }

    /**
     * @description
     * Returns the number of CustomerPools. With one pool, every Store shares one customer base.
     * It needs no global context. The count is cached for a minute, and refreshed when a pool is
     * created or deleted.
     */
    async count(ctx: RequestContext): Promise<number> {
        const cached = await this.cacheService.get<number>(POOL_COUNT_CACHE_KEY);
        if (cached != null) {
            return cached;
        }
        const count = await this.connection.getRepository(ctx, CustomerPool).count();
        await this.cacheService.set(POOL_COUNT_CACHE_KEY, count, { ttl: POOL_COUNT_CACHE_TTL_MS });
        return count;
    }

    /**
     * @description
     * Returns the CustomerPools.
     */
    async findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<CustomerPool>,
    ): Promise<PaginatedList<CustomerPool>> {
        assertGlobalContext(ctx);
        const [items, totalItems] = await this.listQueryBuilder
            .build(CustomerPool, options, { ctx })
            .getManyAndCount();
        return { items, totalItems };
    }

    /**
     * @description
     * Returns the CustomerPool with the given id, if there is one.
     */
    async findOne(ctx: RequestContext, id: ID): Promise<CustomerPool | undefined> {
        assertGlobalContext(ctx);
        const pool = await this.connection.getRepository(ctx, CustomerPool).findOne({ where: { id } });
        return pool ?? undefined;
    }

    /**
     * @description
     * Creates a CustomerPool. The code is trimmed, and must be unique regardless of case.
     */
    async create(ctx: RequestContext, input: CreateCustomerPoolInput): Promise<CustomerPool> {
        assertGlobalContext(ctx);
        const code = await this.validCode(ctx, input.code);
        const pool = await this.save(ctx, new CustomerPool({ code }));
        await this.cacheService.delete(POOL_COUNT_CACHE_KEY);
        await this.eventBus.publish(new CustomerPoolEvent(ctx, pool, 'created', input));
        return assertFound(this.findOne(ctx, pool.id));
    }

    /**
     * @description
     * Updates a CustomerPool. The code of the default pool cannot be changed, because Vendure
     * finds the pool of a new Store by it.
     */
    async update(ctx: RequestContext, input: UpdateCustomerPoolInput): Promise<CustomerPool> {
        assertGlobalContext(ctx);
        const pool = await this.connection.getEntityOrThrow(ctx, CustomerPool, input.id);
        // A change of case only is a rename too: validCode() excludes this pool from the comparison.
        if (input.code != null && input.code.trim() !== pool.code) {
            if (pool.code === DEFAULT_CUSTOMER_POOL_CODE) {
                throw new UserInputError('error.cannot-rename-default-customer-pool');
            }
            pool.code = await this.validCode(ctx, input.code, pool.id);
            await this.save(ctx, pool);
        }
        await this.eventBus.publish(new CustomerPoolEvent(ctx, pool, 'updated', input));
        return assertFound(this.findOne(ctx, pool.id));
    }

    /**
     * @description
     * Deletes a CustomerPool. The default pool, and a pool which a Store uses, are not deleted.
     */
    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        assertGlobalContext(ctx);
        const pool = await this.connection.getEntityOrThrow(ctx, CustomerPool, id);
        if (pool.code === DEFAULT_CUSTOMER_POOL_CODE) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.cannot-delete-default-customer-pool'),
            };
        }
        const stores = await this.connection.getRepository(ctx, Store).find({ where: { poolId: pool.id } });
        if (stores.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.cannot-delete-customer-pool-with-stores', {
                    storeCodes: stores.map(store => store.code).join(', '),
                }),
            };
        }
        // Every PoolScoped table, a plugin's own included. Soft-deleted Customers count too: their
        // rows still reference the pool.
        let accounts = 0;
        const manager = this.connection.getRepository(ctx, CustomerPool).manager;
        for (const metadata of manager.connection.entityMetadatas) {
            if (
                metadata.tableType !== 'entity-child' &&
                metadata.tableType !== 'view' &&
                isPoolScoped(metadata)
            ) {
                accounts += await manager
                    .getRepository(metadata.target)
                    .count({ where: { poolId: pool.id } });
            }
        }
        if (accounts) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.cannot-delete-customer-pool-with-accounts', {
                    count: accounts,
                }),
            };
        }
        const deletedPool = new CustomerPool(pool);
        await this.connection.getRepository(ctx, CustomerPool).remove(pool);
        await this.cacheService.delete(POOL_COUNT_CACHE_KEY);
        await this.eventBus.publish(new CustomerPoolEvent(ctx, deletedPool, 'deleted', id));
        return { result: DeletionResult.DELETED };
    }

    /**
     * Returns the trimmed code. The comparison ignores case, as the unique index of MySQL and
     * MariaDB does.
     */
    private async validCode(ctx: RequestContext, input: string, poolId?: ID): Promise<string> {
        const code = input.trim();
        if (!code) {
            throw new UserInputError('error.customer-pool-code-required');
        }
        const query = this.connection
            .getRepository(ctx, CustomerPool)
            .createQueryBuilder('pool')
            .where('LOWER(pool.code) = LOWER(:code)', { code });
        if (poolId != null) {
            query.andWhere('pool.id != :poolId', { poolId });
        }
        if (await query.getCount()) {
            throw new UserInputError('error.customer-pool-code-not-unique', { code });
        }
        return code;
    }

    /** A concurrent write can take the code after validCode() has run. */
    private async save(ctx: RequestContext, pool: CustomerPool): Promise<CustomerPool> {
        try {
            return await this.connection.getRepository(ctx, CustomerPool).save(pool);
        } catch (e) {
            if (isUniqueConstraintViolationError(e)) {
                throw new UserInputError('error.customer-pool-code-not-unique', { code: pool.code });
            }
            throw e;
        }
    }
}
