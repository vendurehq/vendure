import { Injectable } from '@nestjs/common';
import { ID, Type } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';
import { FindOptionsRelations, In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { VendureEntity } from '../../../entity/base/base.entity';

/**
 * @description
 * Options of {@link EntityLoaderService.byId}.
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
export interface EntityLoaderOptions<T extends VendureEntity> {
    /**
     * @description
     * Relations to load with each entity.
     */
    relations?: FindOptionsRelations<T>;
    /**
     * @description
     * Whether soft-deleted entities are found too. Defaults to `false`.
     */
    withDeleted?: boolean;
}

/**
 * The most ids one query asks for, so that a long list does not exceed the parameter limit of a driver.
 */
const MAX_BATCH_SIZE = 500;

/**
 * @description
 * Loads entities by id in a batch. The ids requested in the same tick of the event loop are
 * fetched with one query, and the entities are cached for the lifetime of the {@link RequestContext},
 * so that a list of N parents costs one query and not N.
 *
 * The loader reads the entity as the repository finds it. It applies no channel, Store or owner
 * scope, so the caller checks that the current context may read what it returns.
 *
 * @example
 * ```ts
 * const seller = await this.entityLoader.byId(ctx, Seller).load(sellerId);
 * ```
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
@Injectable()
export class EntityLoaderService {
    constructor(
        private connection: TransactionalConnection,
        private requestContextCache: RequestContextCacheService,
    ) {}

    /**
     * @description
     * Returns the request-cached loader of an entity type. `load(id)` resolves to the entity, or to
     * `undefined` if no entity has the id.
     */
    byId<T extends VendureEntity>(
        ctx: RequestContext,
        entity: Type<T>,
        options: EntityLoaderOptions<T> = {},
    ): DataLoader<ID, T | undefined, string> {
        const cacheKey = `EntityLoaderService.byId:${entity.name}:${options.withDeleted ? 'withDeleted' : ''}:${JSON.stringify(options.relations ?? {})}`;
        return this.requestContextCache.get(
            ctx,
            cacheKey,
            () =>
                new DataLoader<ID, T | undefined, string>(
                    async ids => {
                        const found = await this.connection.getRepository(ctx, entity).find({
                            where: { id: In([...ids]) } as any,
                            relations: options.relations,
                            withDeleted: options.withDeleted,
                        });
                        const byId = new Map<string, T>(found.map(e => [String(e.id), e]));
                        return ids.map(id => byId.get(String(id)));
                    },
                    { maxBatchSize: MAX_BATCH_SIZE, cacheKeyFn: String },
                ),
        );
    }
}
