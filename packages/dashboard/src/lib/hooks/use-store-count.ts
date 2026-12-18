import { useScope } from '@/vdb/hooks/use-scope.js';
import { useRememberedListTotal } from '@vendure-io/ui/components/molecules/data-table/data-table';

/**
 * The number of Stores the administrator covers. A page can show before the Stores load. Until they
 * do, this is the number of the last visit, so that what a page shows only with several Stores, such
 * as a Store picker, has its place from the first frame.
 */
export function useStoreCount(): number {
    const { stores } = useScope();
    const remembered = useRememberedListTotal('scope-stores', stores.isLoading ? null : stores.totalItems);
    return stores.isLoading ? (remembered ?? 0) : stores.totalItems;
}
