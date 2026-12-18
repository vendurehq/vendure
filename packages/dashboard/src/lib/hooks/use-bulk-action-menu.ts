import { BulkActionMenuContext } from '@/vdb/components/data-table/bulk-action-menu-context.js';
import { useContext } from 'react';

/**
 * The state of the `BulkActionMenu` the component renders in, or `null` outside one.
 */
export function useBulkActionMenu() {
    return useContext(BulkActionMenuContext);
}
