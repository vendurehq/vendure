import { createContext, useContext, useState } from 'react';

import { DropdownMenu, DropdownMenuContent } from '../ui/dropdown-menu.js';

const BulkActionMenuContext = createContext<{ closedButMounted: boolean } | null>(null);

/**
 * Whether the component renders inside a `BulkActionMenu`.
 */
export function useIsInBulkActionMenu() {
    return useContext(BulkActionMenuContext) !== null;
}

/**
 * The menu that holds bulk actions. A bulk action can render a dialog next to
 * its menu item, so the dialog is part of the menu popup in the React tree.
 * When an item is pressed, the menu closes but its popup stays mounted, so the
 * dialog the item opens stays open while the menu is gone. Items inside this
 * menu always close it (see `DataTableBulkActionItem`).
 *
 * Use `BulkActionMenuContent` for its popup.
 */
export function BulkActionMenu({
    onOpenChange,
    children,
    ...props
}: Omit<React.ComponentProps<typeof DropdownMenu>, 'children'> & { children?: React.ReactNode }) {
    const [closedButMounted, setClosedButMounted] = useState(false);
    return (
        <DropdownMenu
            {...props}
            onOpenChange={(open, eventDetails) => {
                const keepMounted = !open && eventDetails.reason === 'item-press';
                setClosedButMounted(keepMounted);
                if (keepMounted) {
                    eventDetails.preventUnmountOnClose();
                    // The menu stays mounted, so it does not return the focus to its
                    // trigger. Move it there before a dialog opens: the dialog gives
                    // the focus back to the element that had it when it opened.
                    focusTrigger(eventDetails.event?.target);
                }
                onOpenChange?.(open, eventDetails);
            }}
        >
            <BulkActionMenuContext.Provider value={{ closedButMounted }}>
                {children}
            </BulkActionMenuContext.Provider>
        </DropdownMenu>
    );
}

/**
 * The popup of a `BulkActionMenu`. While the menu is closed but stays mounted
 * for a dialog, the popup is inert: it still plays its closing fade, but its
 * items cannot be focused, clicked or read by a screen reader.
 */
export function BulkActionMenuContent(props: React.ComponentProps<typeof DropdownMenuContent>) {
    const closedButMounted = useContext(BulkActionMenuContext)?.closedButMounted ?? false;
    return <DropdownMenuContent {...props} inert={closedButMounted || undefined} />;
}

function focusTrigger(target: EventTarget | null | undefined) {
    const menu = target instanceof Element ? target.closest('[role="menu"]') : null;
    const triggerId = menu?.getAttribute('aria-labelledby');
    const trigger = triggerId ? document.getElementById(triggerId) : null;
    trigger?.focus();
}
