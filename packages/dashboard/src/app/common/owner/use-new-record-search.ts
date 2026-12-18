import { useScope } from '@/vdb/hooks/use-scope.js';
import { OWNER_FILTER_ID, storeIdOfOwnerValue } from '@/vdb/utils/owner-filter.js';
import { useSearch } from '@tanstack/react-router';

import { StoreSearch } from '../store-search.js';

/**
 * The search params of a list's link to a new record's page. When the list's Owner filter names
 * one Store, the link gives that Store, and the new record's page takes it as the owner.
 */
export function useNewRecordSearch(): StoreSearch {
    const { isGlobal } = useScope();
    const filters: unknown = useSearch({ strict: false, select: search => search.filters });
    // A list has the Owner filter in the global scope only: a filter kept in the URL is stale
    if (!isGlobal || !Array.isArray(filters)) {
        return {};
    }
    const owners: unknown = filters.find(filter => filter?.id === OWNER_FILTER_ID)?.value;
    const store = Array.isArray(owners) && owners.length === 1 ? storeIdOfOwnerValue(owners[0]) : undefined;
    return store ? { store } : {};
}
