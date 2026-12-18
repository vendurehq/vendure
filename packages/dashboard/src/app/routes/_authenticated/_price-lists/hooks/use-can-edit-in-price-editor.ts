import { usePermissions } from '@/vdb/hooks/use-permissions.js';

import { canEditPrices, canOpenPriceEditor } from '../utils/price-editor-search.js';

/** Whether the active role can open the price editor and change prices in it. */
export function useCanEditInPriceEditor() {
    const { hasPermissions } = usePermissions();
    return canOpenPriceEditor(hasPermissions) && canEditPrices(hasPermissions);
}
