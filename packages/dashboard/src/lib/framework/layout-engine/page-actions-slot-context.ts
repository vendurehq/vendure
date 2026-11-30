import { createContext } from 'react';

/**
 * The element at the right end of the header bar that holds the actions of the
 * current page. `AppLayout` provides it; `Page` renders its `PageActionBar` there
 * through a portal. `null` outside `AppLayout`, where the actions stay in the page.
 */
export const PageActionsSlotContext = createContext<HTMLElement | null>(null);
