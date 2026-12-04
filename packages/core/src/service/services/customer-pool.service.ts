import { Injectable } from '@nestjs/common';
import {
    CreateCustomerPoolInput,
    DeletionResponse,
    DeletionResult,
    UpdateCustomerPoolInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { UserInputError } from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import { ListQueryOptions } from '../../common/types/common-types';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { CustomerPool } from '../../entity/customer-pool/customer-pool.entity';
import { Store } from '../../entity/store/store.entity';
import { EventBus } from '../../event-bus/event-bus';
import { CustomerPoolEvent } from '../../event-bus/events/customer-pool-event';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { DEFAULT_CUSTOMER_POOL_CODE } from '../helpers/store-mirror/store-mirror';
import { assertGlobalContext } from '../helpers/utils/assert-global-context';
import { isUniqueConstraintViolationError } from '../helpers/utils/db-errors';

/**
 * @description
 * Contains methods relating to {@link CustomerPool} entities.
 *
 * CustomerPools are shared by Stores, so every method throws a `ForbiddenError` unless the
 * RequestContext is global (see `RequestContext.isGlobal`).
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
    ) {}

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
        await this.eventBus.publish(new CustomerPoolEvent(ctx, pool, 'created', input));
        return pool;
    }

    /**
     * @description
     * Updates a CustomerPool. The code of the default pool cannot be changed, because Vendure
     * finds the pool of a new Store by it.
     */
    async update(ctx: RequestContext, input: UpdateCustomerPoolInput): Promise<CustomerPool> {
        assertGlobalContext(ctx);
        const pool = await this.connection.getEntityOrThrow(ctx, CustomerPool, input.id);
        if (input.code != null && input.code.trim() !== pool.code) {
            if (pool.code === DEFAULT_CUSTOMER_POOL_CODE) {
                throw new UserInputError('error.cannot-rename-default-customer-pool');
            }
            pool.code = await this.validCode(ctx, input.code, pool.id);
            await this.save(ctx, pool);
        }
        await this.eventBus.publish(new CustomerPoolEvent(ctx, pool, 'updated', input));
        return pool;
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
        const deletedPool = new CustomerPool(pool);
        await this.connection.getRepository(ctx, CustomerPool).remove(pool);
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
