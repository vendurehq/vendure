import { Logger } from '@vendure/core';
import { afterAll, expect } from 'vitest';

const STORE_MIRROR =
    'writeStoreMirror() copies a Channel, whose own write runs the interceptors. Migrations call it without a RequestContext';
const SQL_CACHE = 'SqlCacheStrategy writes outside the transaction, so that a rollback keeps the cache';

/**
 * The writes of core which may skip the EntityInterceptors, with the reason. The "Known gaps"
 * section of the Entity interceptors guide lists the same writes. A write outside the transaction
 * only shows on Postgres, MariaDB and MySQL, because SQLite and sql.js share one connection.
 */
const ALLOWED_SKIPPED_WRITES: Record<string, string> = {
    'CacheItem delete': `${SQL_CACHE}. It only shows as a bulk write because sqljs shares one connection`,
    'CacheItem delete outside the transaction': SQL_CACHE,
    'CacheItem insert outside the transaction': SQL_CACHE,
    'CacheTag insert outside the transaction': SQL_CACHE,
    'InterceptedNote insert outside the transaction':
        'entity-interceptor.e2e-spec.ts checks the warning with a write through rawConnection',
    'InterceptedNote update': 'entity-interceptor.e2e-spec.ts checks the warning with a QueryBuilder update',
    'Market delete': STORE_MIRROR,
    'Market update': STORE_MIRROR,
    'OrderHistoryEntry insert outside the transaction':
        'order-concurrency.e2e-spec.ts writes on a second connection to check that it is not blocked',
    'PriceList delete': STORE_MIRROR,
    'PriceList update': STORE_MIRROR,
    'SalesChannel delete': STORE_MIRROR,
    'SalesChannel update': STORE_MIRROR,
    'Store delete': STORE_MIRROR,
    'Store update': STORE_MIRROR,
};

function toSkippedWrite(message: string): string {
    const bulk = /^A bulk (update|delete) of (\w+) skipped/.exec(message);
    if (bulk) {
        return `${bulk[2]} ${bulk[1]}`;
    }
    const outside = /^(\w+) (insert|update|delete) ran outside the transaction/.exec(message);
    return outside ? `${outside[1]} ${outside[2]} outside the transaction` : message;
}

if (process.env.PACKAGE === 'core') {
    const skipped = new Set<string>();
    const warn = Logger.warn.bind(Logger);
    Logger.warn = (...args: Parameters<typeof Logger.warn>) => {
        const [message, context] = args;
        if (context === 'EntityInterceptor') {
            const write = toSkippedWrite(message);
            if (!(write in ALLOWED_SKIPPED_WRITES)) {
                skipped.add(write);
            }
        }
        warn(...args);
    };

    afterAll(() => {
        expect(
            [...skipped].sort((a, b) => a.localeCompare(b)).join(', '),
            'Writes which skip the EntityInterceptors. Write through the repository which ' +
                'TransactionalConnection.getRepository(ctx, entity) returns, in the transaction of the request, ' +
                'or add the write to e2e-common/skipped-write-check.ts.',
        ).toBe('');
    });
}
