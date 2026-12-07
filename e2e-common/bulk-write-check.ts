import { Logger } from '@vendure/core';
import { afterAll, expect } from 'vitest';

const STORE_MIRROR =
    'writeStoreMirror() copies a Channel, whose own write runs the interceptors. Migrations call it without a RequestContext';

/**
 * The bulk writes of core which may skip the EntityInterceptors, with the reason. The "Known gaps"
 * section of the Entity interceptors guide lists the same writes.
 */
const ALLOWED_BULK_WRITES: Record<string, string> = {
    'CacheItem delete':
        'SqlCacheStrategy.delete() writes outside the transaction, which only shows here because sqljs shares one connection',
    'InterceptedNote update': 'entity-interceptor.e2e-spec.ts checks the warning with a QueryBuilder update',
    'Market delete': STORE_MIRROR,
    'Market update': STORE_MIRROR,
    'PriceList delete': STORE_MIRROR,
    'PriceList update': STORE_MIRROR,
    'SalesChannel delete': STORE_MIRROR,
    'SalesChannel update': STORE_MIRROR,
    'Store delete': STORE_MIRROR,
    'Store update': STORE_MIRROR,
};

if (process.env.PACKAGE === 'core') {
    const skipped = new Set<string>();
    const warn = Logger.warn.bind(Logger);
    Logger.warn = (message: string, context?: string) => {
        if (context === 'EntityInterceptor') {
            const match = /^A bulk (update|delete) of (\w+) skipped/.exec(message);
            const write = match ? `${match[2]} ${match[1]}` : message;
            if (!(write in ALLOWED_BULK_WRITES)) {
                skipped.add(write);
            }
        }
        warn(message, context);
    };

    afterAll(() => {
        expect(
            [...skipped].sort((a, b) => a.localeCompare(b)).join(', '),
            'Bulk writes which skip the EntityInterceptors. Write through the repository which TransactionalConnection.getRepository(ctx, entity) returns, or add the write to e2e-common/bulk-write-check.ts.',
        ).toBe('');
    });
}
