import { createContext } from 'react';

/**
 * Set by `BulkActionMenu`. `closedButMounted` is true while the menu is closed
 * but keeps its popup mounted for a dialog that one of its items opened.
 */
export const BulkActionMenuContext = createContext<{ closedButMounted: boolean } | null>(null);
