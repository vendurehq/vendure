import { useScope } from '@/vdb/hooks/use-scope.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { useRememberedListTotal } from '@vendure-io/ui/components/molecules/data-table/data-table';

/**
 * Whether the shop has a Seller next to the one that every server has, so that a list has something
 * to show in a Seller column. While the Sellers load, the last visit decides. It is also true when
 * the administrator can't list every Seller, because then nobody knows.
 */
export function useHasSellers(): boolean {
    const { coverage, sellers } = useScope();
    // Without any Seller, the list has not loaded or could not be read
    const total = coverage.global && sellers.totalItems > 0 ? sellers.totalItems : null;
    const remembered = useRememberedListTotal('scope-sellers', total);
    return !coverage.global || (total ?? remembered ?? Infinity) > 1;
}

/** Whether a catalog has more than one owner, so that a list has something to show in an Owner column. */
export function useHasSeveralOwners(): boolean {
    const hasSeveralStores = useStoreCount() > 1;
    return useHasSellers() || hasSeveralStores;
}
