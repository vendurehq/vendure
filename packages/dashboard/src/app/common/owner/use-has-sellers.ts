import { useRememberedTotal } from '@/vdb/hooks/use-remembered-total.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';

/**
 * Whether the shop has a Seller next to the one that every server has, so that a list has something
 * to show in a Seller column. While the Sellers load, the last visit decides. It is also true when
 * the administrator can't list every Seller, because then nobody knows.
 */
export function useHasSellers(): boolean {
    const { coverage, sellers } = useScope();
    // Without any Seller, the list has not loaded or could not be read
    const isKnown = coverage.global && sellers.totalItems > 0;
    const total = useRememberedTotal('sellers', isKnown ? sellers.totalItems : undefined);
    return !coverage.global || total === undefined || total > 1;
}

/** Whether a catalog has more than one owner, so that a list has something to show in an Owner column. */
export function useHasSeveralOwners(): boolean {
    const hasSeveralStores = useStoreCount() > 1;
    return useHasSellers() || hasSeveralStores;
}
