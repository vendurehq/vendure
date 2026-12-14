import { PageActionsSlotContext } from '@/vdb/framework/layout-engine/page-actions-slot-context.js';
import { useContext } from 'react';

/**
 * The header bar element that holds the actions of the current page, or `null`
 * outside `AppLayout`.
 */
export function usePageActionsSlot() {
    return useContext(PageActionsSlotContext);
}
