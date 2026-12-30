import { useRememberedTotal } from '@/vdb/hooks/use-remembered-total.js';
import { useScope } from '@/vdb/hooks/use-scope.js';

/**
 * The number of Stores the administrator covers. A page can show before the Stores load. Until they
 * do, this is the number of the last visit, so that what a page shows only with several Stores, such
 * as a Store column, has its place from the first render.
 */
export function useStoreCount(): number {
    const { stores } = useScope();
    return useRememberedTotal('stores', stores.isLoading ? undefined : stores.totalItems) ?? 0;
}

/** Whether the administrator covers one Store, whose page `/stores` then opens. */
export function useHasOnlyStore(): boolean {
    const { scope } = useScope();
    return useStoreCount() === 1 && scope?.kind !== 'SELLER';
}
