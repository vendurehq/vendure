import { PermissionGuard } from '@/vdb/components/shared/permission-guard.js';
import { Popover, PopoverContent, PopoverTrigger } from '@/vdb/components/ui/popover.js';
import { usePage } from '@/vdb/hooks/use-page.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { cn } from '@/vdb/lib/utils.js';
import React, { useEffect, useState } from 'react';

import { DevModeButton } from './dev-mode-button.js';
import { DevModeDetail, devModeOutlineClassName, useDevModeButtonPlacement } from './location-wrapper.js';

// Singleton state for hover tracking across all action bar items
let globalHoveredActionBarItemId: string | null = null;
const actionBarHoverListeners: Set<(id: string | null) => void> = new Set();

const setGlobalHoveredActionBarItemId = (id: string | null) => {
    globalHoveredActionBarItemId = id;
    actionBarHoverListeners.forEach(listener => listener(id));
};

/**
 * Internal component that renders the dev-mode wrapper with hover highlight and popover.
 * Shared between ActionBarItem and ActionBarItemWrapper to eliminate duplication.
 */
function DevModeActionBarWrapper({
    children,
    itemId,
}: Readonly<{
    children: React.ReactNode;
    itemId: string;
}>) {
    const page = usePage();
    const [isPopoverOpen, setIsPopoverOpen] = useState(false);
    const { anchorStyle, buttonProps } = useDevModeButtonPlacement('item', 'sm');
    const [hoveredId, setHoveredId] = useState<string | null>(globalHoveredActionBarItemId);

    // Generate a unique tracking ID that includes the page context
    const trackingId = `${page.pageId ?? 'unknown'}-actionbar-${itemId}`;
    const isHovered = hoveredId === trackingId;

    // Subscribe to global hover changes
    useEffect(() => {
        const listener = (newHoveredId: string | null) => {
            setHoveredId(newHoveredId);
        };
        actionBarHoverListeners.add(listener);
        return () => {
            actionBarHoverListeners.delete(listener);
        };
    }, []);

    const handleMouseEnter = () => {
        setGlobalHoveredActionBarItemId(trackingId);
    };

    const handleMouseLeave = () => {
        setGlobalHoveredActionBarItemId(null);
    };

    return (
        <div
            // Matches the radius of a default-size Button.
            className={cn('rounded-xl', devModeOutlineClassName(isHovered || isPopoverOpen, 'item'))}
            style={anchorStyle}
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
        >
            <div
                className={cn(
                    'absolute top-0 end-0 transition-[visibility] duration-fast ease-default z-10',
                    isHovered || isPopoverOpen ? 'visible' : 'invisible',
                )}
            >
                <Popover open={isPopoverOpen} onOpenChange={setIsPopoverOpen}>
                    <PopoverTrigger render={<DevModeButton {...buttonProps} />} />
                    <PopoverContent className="w-40 p-2">
                        <div className="space-y-1.5">
                            {page.pageId && <DevModeDetail label="pageId" value={page.pageId} />}
                            <DevModeDetail label="itemId" value={itemId} />
                        </div>
                    </PopoverContent>
                </Popover>
            </div>
            {children}
        </div>
    );
}

/**
 * @description
 * Props for the ActionBarItem component.
 *
 * @docsCategory page-layout
 * @docsPage PageActionBar
 * @since 3.5.2
 */
export interface ActionBarItemProps {
    /**
     * @description
     * The content of the action bar item, typically a Button component.
     */
    children: React.ReactNode;
    /**
     * @description
     * A unique identifier for this action bar item. This ID is used by extensions
     * to position their items relative to this one via `position.itemId`.
     *
     * Note: Extensions should use this exact `itemId` value in their `position.itemId`
     * field to target this item.
     */
    itemId: string;
    /**
     * @description
     * If provided, the logged-in user must have one or more of the specified
     * permissions in order for the item to render.
     *
     * While the permissions load, the item renders invisibly and inert, so the bar
     * keeps its place. Its component mounts then even for a user without the
     * permission: keep requests that need it out of the item, or check
     * `usePermissions` inside.
     */
    requiresPermission?: string | string[];
    /**
     * @description
     * Keeps the item visible on mobile viewports, where the action bar shows only its primary
     * action: the last inline item without `showOnMobile`. The item then comes before the
     * actions, whatever its place among the children. Set it on an item that names or sets what
     * the page shows, such as a Store picker, and not on an action.
     *
     * @default false
     * @since 4.0.0
     */
    showOnMobile?: boolean;
}

/**
 * @description
 * A component for wrapping action bar items with a unique ID. This should be used as a child
 * of the {@link PageActionBar} component. Each item is given an `itemId` which allows
 * extensions to position their items relative to it using `position.itemId`.
 *
 * **Mobile behavior:** On mobile viewports, only the **last** inline `ActionBarItem` without
 * `showOnMobile` is visible (treated as the primary action, e.g. Save/Update/Create), and before
 * it those with `showOnMobile`. All other inline items are hidden, while extension buttons remain
 * visible alongside the primary action. Place your primary action as the last `ActionBarItem`
 * child of {@link PageActionBar}.
 *
 * In developer mode, hovering over the item will show a popover with the `pageId` and `itemId`,
 * making it easy to discover the correct IDs for extension positioning.
 *
 * @example
 * ```tsx
 * <PageActionBar>
 *     <ActionBarItem itemId="save-button" requiresPermission={['UpdateProduct']}>
 *         <Button type="submit">Save</Button>
 *     </ActionBarItem>
 * </PageActionBar>
 * ```
 *
 * @docsCategory page-layout
 * @docsPage PageActionBar
 * @since 3.5.2
 */
export function ActionBarItem({ children, itemId, requiresPermission }: Readonly<ActionBarItemProps>) {
    const { settings } = useUserSettings();
    const { permissionsLoaded } = usePermissions();

    // Until the permissions load, the item holds its place, hidden and inert, so the
    // bar does not grow when it appears. Without the permission it then goes away.
    const content = !requiresPermission ? (
        children
    ) : permissionsLoaded ? (
        <PermissionGuard requires={requiresPermission}>{children}</PermissionGuard>
    ) : (
        <span className="contents invisible" aria-hidden inert>
            {children}
        </span>
    );

    if (settings.devMode) {
        return <DevModeActionBarWrapper itemId={itemId}>{content}</DevModeActionBarWrapper>;
    }
    return <>{content}</>;
}

/**
 * Internal wrapper component used by PageActionBar to wrap extension items
 * with dev-mode location information. Unlike ActionBarItem, this does not handle
 * permissions (those are handled by PageActionBarItem).
 *
 * @internal
 */
export function ActionBarItemWrapper({
    children,
    itemId,
    demotePrimary,
}: Readonly<{
    children: React.ReactNode;
    itemId: string;
    demotePrimary?: boolean;
}>) {
    const { settings } = useUserSettings();

    // Extension buttons must not compete with the page's own primary action, so the
    // primary/brand tokens are remapped to secondary within this slot. This relies on
    // `@theme inline`, which makes utilities like `bg-primary` read the overridden
    // custom property. `contents` keeps the wrapper out of the flex layout, and
    // portalled content (dialogs etc.) is unaffected since the override is DOM-scoped.
    const content = demotePrimary ? (
        <div className="contents [--primary:var(--secondary)] [--primary-foreground:var(--secondary-foreground)] [--brand:var(--secondary)] [--brand-foreground:var(--secondary-foreground)]">
            {children}
        </div>
    ) : (
        children
    );

    if (settings.devMode) {
        return <DevModeActionBarWrapper itemId={itemId}>{content}</DevModeActionBarWrapper>;
    }
    return <>{content}</>;
}
