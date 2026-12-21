import { ID } from '@vendure/common/lib/shared-types';
import { FindOptionsWhere, In, IsNull } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { InternalServerError } from '../../../common/error/errors';

import type { StoreAssignmentMetadata } from './store-assignment.service';

/**
 * The find conditions of the assignment rows of the given entities, in the given Stores
 * (all of them if omitted), including the row filter of the assignment entity.
 */
export function rowWhere(
    meta: Pick<StoreAssignmentMetadata, 'entityIdProperty' | 'scopeIdProperty' | 'rowFilter'>,
    entityIds: ID | ReturnType<typeof In> | undefined,
    scopeIds?: ID | ReturnType<typeof In>,
): FindOptionsWhere<any> {
    const where: FindOptionsWhere<any> =
        entityIds === undefined ? {} : { [meta.entityIdProperty]: entityIds };
    if (scopeIds !== undefined) {
        where[meta.scopeIdProperty] = scopeIds;
    }
    for (const column of Object.keys(meta.rowFilter)) {
        where[column] = IsNull();
    }
    return where;
}

/**
 * Assignment rows are read and written for a Store. Without its id, the query's
 * `where` would drop it, which TypeORM 0.3 ignores, and use the row of an arbitrary Store.
 */
export function requireStoreId(storeId: ID | undefined): ID {
    if (storeId == null) {
        throw new InternalServerError(
            'Assignment rows are read and written for a Store, but no id was given. Pass ' +
                'the id of a Store, or use a RequestContext which has one.',
        );
    }
    return storeId;
}

interface Batch {
    pending: Map<string, Promise<unknown>>;
    queue: Array<{ id: string; resolve: (v: any) => void; reject: (e: any) => void }>;
    scheduled: boolean;
}

/**
 * Loads the value of one entity id with `load`, batching the calls made in the same tick for
 * the same `cacheKey` and Store into one call. Only reads which are still pending are shared,
 * so a later read sees the current rows.
 */
export function loadBatched<V>(
    ctx: RequestContext,
    requestContextCache: RequestContextCacheService,
    cacheKey: string,
    storeId: ID,
    entityId: ID,
    load: (ids: string[]) => Promise<Map<string, V>>,
): Promise<V | undefined> {
    const byStore = requestContextCache.get(ctx, cacheKey, () => new Map()) as Map<string, Batch>;
    let batch = byStore.get(String(storeId));
    if (!batch) {
        batch = { pending: new Map(), queue: [], scheduled: false };
        byStore.set(String(storeId), batch);
    }
    const key = String(entityId);
    let promise = batch.pending.get(key);
    if (!promise) {
        const current = batch;
        promise = new Promise((resolve, reject) => current.queue.push({ id: key, resolve, reject }));
        batch.pending.set(key, promise);
        if (!batch.scheduled) {
            batch.scheduled = true;
            process.nextTick(() => flush(current, load));
        }
    }
    return promise as Promise<V | undefined>;
}

async function flush(batch: Batch, load: (ids: string[]) => Promise<Map<string, unknown>>) {
    const queue = batch.queue;
    batch.queue = [];
    batch.scheduled = false;
    for (const item of queue) {
        batch.pending.delete(item.id);
    }
    try {
        const values = await load(queue.map(q => q.id));
        queue.forEach(item => item.resolve(values.get(item.id)));
    } catch (e: any) {
        queue.forEach(item => item.reject(e));
    }
}
