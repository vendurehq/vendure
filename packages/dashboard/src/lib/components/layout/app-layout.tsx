import { AppSidebar } from '@/vdb/components/layout/app-sidebar.js';
import { CommandPaletteProvider } from '@/vdb/components/layout/command-palette.js';
import { DevModeIndicator } from '@/vdb/components/layout/dev-mode-indicator.js';
import { GeneratedBreadcrumbs } from '@/vdb/components/layout/generated-breadcrumbs.js';
import { KeyboardShortcutsProvider } from '@/vdb/components/layout/keyboard-shortcuts.js';
import { PermissionGuard } from '@/vdb/components/shared/permission-guard.js';
import { AppShellHeader, AppShellMain, pageFrameClassName } from '@/vdb/components/ui/app-shell.js';
import { Kbd } from '@/vdb/components/ui/kbd.js';
import { Separator } from '@/vdb/components/ui/separator.js';
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/vdb/components/ui/sidebar.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/vdb/components/ui/tooltip.js';
import { CustomProviders } from '@/vdb/framework/extension-api/custom-providers.js';
import {
    DashboardToolbarItemDefinition,
    ToolbarItemPosition,
} from '@/vdb/framework/extension-api/types/toolbar.js';
import { PageActionsSlotContext } from '@/vdb/framework/layout-engine/page-actions-slot-context.js';
import { getToolbarItemRegistry } from '@/vdb/framework/toolbar/toolbar-extensions.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { formatShortcut } from '@/vdb/keyboard-shortcut.js';
import { cn } from '@/vdb/lib/utils.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Outlet } from '@tanstack/react-router';
import React from 'react';

import { headerGrid } from './header-grid.js';
import { DevModeToolbarItemWrapper } from './toolbar-item-wrapper.js';

interface BuiltInToolbarItem {
    id: string;
    component: React.FunctionComponent;
    shouldRender?: boolean;
}

type MergedToolbarItem =
    | { type: 'builtin'; item: BuiltInToolbarItem }
    | { type: 'extension'; item: DashboardToolbarItemDefinition };

/**
 * Merges built-in toolbar items with extension items, applying position-based ordering.
 * Uses the same priority sorting as action bar items: before=1, replace=2, after=3.
 */
function mergeToolbarItems(
    builtinItems: BuiltInToolbarItem[],
    extensionItems: DashboardToolbarItemDefinition[],
): MergedToolbarItem[] {
    const result: MergedToolbarItem[] = [];

    // First, add extension items WITHOUT a position (they go first)
    const unpositionedExtensions = extensionItems.filter(ext => !ext.position);
    for (const ext of unpositionedExtensions) {
        result.push({ type: 'extension', item: ext });
    }

    // Process each built-in item and find extension items targeting it
    for (const builtinItem of builtinItems) {
        const matchingExtensions = extensionItems.filter(ext => ext.position?.itemId === builtinItem.id);

        // Sort by order priority: before=1, replace=2, after=3
        const orderPriority: Record<ToolbarItemPosition['order'], number> = {
            before: 1,
            replace: 2,
            after: 3,
        };
        const sortedExtensions = [...matchingExtensions].sort(
            (a, b) => orderPriority[a.position!.order] - orderPriority[b.position!.order],
        );

        const hasReplacement = sortedExtensions.some(ext => ext.position?.order === 'replace');

        let builtinInserted = false;
        for (const ext of sortedExtensions) {
            // Insert built-in item before the first non-"before" extension (if not replaced)
            if (!builtinInserted && !hasReplacement && ext.position?.order !== 'before') {
                result.push({ type: 'builtin', item: builtinItem });
                builtinInserted = true;
            }
            result.push({ type: 'extension', item: ext });
        }

        // If all extensions were "before" or there were no extensions, add built-in at the end
        if (!builtinInserted && !hasReplacement) {
            result.push({ type: 'builtin', item: builtinItem });
        }
    }

    return result;
}

function ToolbarItems() {
    const { settings } = useUserSettings();
    const extensionItems = Array.from(getToolbarItemRegistry().values());

    const builtinItems: BuiltInToolbarItem[] = [
        // Search moved to the top of the sidebar. The id stays as an anchor that draws
        // nothing: an item placed before or after it keeps its place, and an item that
        // replaces it is drawn in its place.
        {
            id: 'search',
            component: () => null,
            shouldRender: false,
        },
        {
            id: 'dev-mode-indicator',
            component: DevModeIndicator,
            shouldRender: settings.devMode,
        },
        // Alerts are removed. The id stays as an anchor that draws nothing, like `search`.
        {
            id: 'alerts',
            component: () => null,
            shouldRender: false,
        },
    ];

    const mergedItems = mergeToolbarItems(builtinItems, extensionItems);

    return (
        <>
            {mergedItems.map(merged => {
                if (merged.type === 'builtin') {
                    const { item } = merged;
                    if (item.shouldRender === false) {
                        return null;
                    }
                    const content = <item.component />;
                    if (settings.devMode) {
                        return (
                            <DevModeToolbarItemWrapper key={item.id} itemId={item.id}>
                                {content}
                            </DevModeToolbarItemWrapper>
                        );
                    }
                    return <React.Fragment key={item.id}>{content}</React.Fragment>;
                }

                const { item } = merged;
                const content = (
                    <PermissionGuard requires={item.requiresPermission ?? []}>
                        <item.component />
                    </PermissionGuard>
                );
                if (settings.devMode) {
                    return (
                        <DevModeToolbarItemWrapper key={item.id} itemId={item.id}>
                            {content}
                        </DevModeToolbarItemWrapper>
                    );
                }
                return <React.Fragment key={item.id}>{content}</React.Fragment>;
            })}
        </>
    );
}

export function AppLayout() {
    const { t } = useLingui();
    // The header bar element that `Page` renders the page actions into.
    const [pageActionsSlot, setPageActionsSlot] = React.useState<HTMLElement | null>(null);
    return (
        <SidebarProvider className="h-svh">
            <KeyboardShortcutsProvider>
                <CommandPaletteProvider>
                    <AppSidebar />
                    <SidebarInset render={<div />} className="overflow-hidden">
                        <PageActionsSlotContext.Provider value={pageActionsSlot}>
                            <div className={cn(headerGrid.container, 'sticky top-0 z-10 shrink-0')}>
                                <AppShellHeader
                                    className={cn('h-auto min-h-13 flex-wrap gap-y-0', headerGrid.columns)}
                                >
                                    <div
                                        className={cn(
                                            'flex h-13 flex-1 items-center justify-start gap-1.5 min-w-0 overflow-hidden -m-1 p-1 sm:basis-96',
                                            headerGrid.group,
                                        )}
                                    >
                                        <div className="flex shrink-0 items-center gap-1.5">
                                            <Tooltip>
                                                <TooltipTrigger
                                                    render={
                                                        <SidebarTrigger
                                                            aria-label={t`Toggle sidebar`}
                                                            className="-ml-1 shrink-0"
                                                        />
                                                    }
                                                />
                                                <TooltipContent>
                                                    <Trans>Toggle sidebar</Trans>{' '}
                                                    <Kbd className="ms-2">{formatShortcut('mod+B')}</Kbd>
                                                </TooltipContent>
                                            </Tooltip>
                                            <Separator
                                                orientation="vertical"
                                                className="me-2 shrink-0 data-vertical:h-4 data-vertical:self-center"
                                            />
                                        </div>
                                        <GeneratedBreadcrumbs />
                                    </div>
                                    {/*
                                     * `invisible` is for this box only, not for the toolbar items and the page
                                     * actions in it. The box grows to the left when the page actions arrive, and
                                     * the browser reports that as a layout shift of the box, although it draws
                                     * nothing itself. An invisible box is not reported.
                                     */}
                                    <div
                                        className={cn(
                                            'invisible *:visible ms-auto flex h-13 items-center justify-end gap-1.5 max-sm:contents',
                                            headerGrid.actions,
                                        )}
                                    >
                                        <div className="flex items-center justify-end gap-2 shrink-0 empty:hidden">
                                            <ToolbarItems />
                                        </div>
                                        {/*
                                         * On phones the actions get their own row so they cannot squeeze the page name.
                                         */}
                                        <div
                                            ref={setPageActionsSlot}
                                            className="contents max-sm:flex max-sm:w-full max-sm:justify-end max-sm:pb-2 max-sm:empty:hidden"
                                        />
                                    </div>
                                </AppShellHeader>
                            </div>
                            <AppShellMain>
                                <div className={pageFrameClassName}>
                                    <CustomProviders location={'layout'}>
                                        <Outlet />
                                    </CustomProviders>
                                </div>
                            </AppShellMain>
                        </PageActionsSlotContext.Provider>
                    </SidebarInset>
                </CommandPaletteProvider>
            </KeyboardShortcutsProvider>
        </SidebarProvider>
    );
}
