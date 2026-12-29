import { toast } from '@/vdb/components/ui/sonner.js';
import { useDataTableContext } from '@/vdb/hooks/use-data-table-context.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { cn } from '@/vdb/lib/utils.js';
import { getSavedViewErrorMessage } from '@/vdb/utils/saved-view-error.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { ChevronDown, MoreHorizontal } from 'lucide-react';
import React, { useEffect, useState } from 'react';

import { useSavedViews } from '../../hooks/use-saved-views.js';
import { SavedView } from '../../types/saved-views.js';
import {
    findMatchingSavedView,
    getSavedViewColumnConfig,
    hasSavedViewChanges,
} from '../../utils/saved-views-utils.js';
import { Button } from '../ui/button.js';
import { Chip } from '../ui/chip.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '../ui/dropdown-menu.js';
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs.js';

import { ColumnConfig } from './data-table-context.js';
import { GlobalViewsSheet } from './global-views-sheet.js';
import { SaveViewDialog } from './save-view-dialog.js';
import { UserViewsSheet } from './user-views-sheet.js';

const INLINE_TAB_LIMIT = 5;

/**
 * Scrolls a tab into view when the keyboard moves the focus to it. The browser does not do this for
 * a tab that is partly visible. The focus of a mouse press is left out: a scroll between the press
 * and the release would move the tab away from the pointer, and the click would be lost.
 */
const showFocusedTab = (event: React.FocusEvent<HTMLElement>) => {
    if (event.target.matches(':focus-visible')) {
        event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
};

/**
 * @description
 * Renders the table's saved views as a row of tabs: an "All" tab (no filters),
 * global views, then the user's own views. When the current filter state does
 * not match any saved view, an "Unsaved view" affordance with an inline Save
 * action appears instead of a separate save button. When the user changes the
 * filters, search term or columns of an applied view, the affordance also offers
 * "Update view", which saves the changes to that view. Management of views lives
 * behind the trailing "…" menu.
 *
 * @docsCategory list-views
 * @since 3.8.0
 */
export const DataTableViewsTabs: React.FC = () => {
    const { t } = useLingui();
    const { userViews, globalViews, savedViewsAreAvailable, canManageGlobalViews, updateView } =
        useSavedViews();
    const { columnFilters, searchTerm, handleApplyView, pageId, appliedViewId, setAppliedViewId } =
        useDataTableContext();
    const { settings } = useUserSettings();
    const [updating, setUpdating] = useState(false);
    const [saveDialogOpen, setSaveDialogOpen] = useState(false);
    const [userSheetOpen, setUserSheetOpen] = useState(false);
    const [globalSheetOpen, setGlobalSheetOpen] = useState(false);

    const sortedGlobalViews = [...globalViews].sort(
        (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
    const allViews = [...sortedGlobalViews, ...userViews];
    const hasActiveFilters = columnFilters.length > 0 || searchTerm.trim().length > 0;
    const activeView = findMatchingSavedView(columnFilters, searchTerm, allViews);
    const isUnsaved = hasActiveFilters && !activeView;

    // The applied view stays known while the user changes its filters, search term or
    // columns, so that the changes can be saved to it. This includes a moment with no
    // filters and no search, for example while the user types a new search term. Applying
    // a view sets it, and the "All" tab clears it. It follows the matching view when the
    // state matches another view (for example after a page load or after "Save").
    const rememberedView = allViews.find(v => v.id === appliedViewId);
    const rememberedViewMatches =
        rememberedView !== undefined &&
        findMatchingSavedView(columnFilters, searchTerm, [rememberedView]) !== undefined;
    const appliedView = activeView && !rememberedViewMatches ? activeView : rememberedView;
    const highlightedViewId = rememberedViewMatches || activeView ? appliedView?.id : undefined;
    useEffect(() => {
        if (savedViewsAreAvailable && appliedView?.id !== appliedViewId) {
            setAppliedViewId?.(appliedView?.id);
        }
    }, [savedViewsAreAvailable, appliedView?.id, appliedViewId, setAppliedViewId]);

    if (!savedViewsAreAvailable) {
        return null;
    }

    const currentColumnConfig = getSavedViewColumnConfig(
        pageId ? settings.tableSettings?.[pageId] : undefined,
    );
    // A view without filters and search is the "All" tab, so it is not offered for an update.
    const canUpdateAppliedView =
        hasActiveFilters &&
        appliedView !== undefined &&
        (canManageGlobalViews || !globalViews.includes(appliedView)) &&
        hasSavedViewChanges(appliedView, columnFilters, searchTerm, currentColumnConfig);

    const showViewActions = isUnsaved || canUpdateAppliedView;

    const applyView = (view: SavedView) => {
        handleApplyView(view.filters, view.columnConfig, view.searchTerm ?? '', view.id);
    };

    const handleUpdateView = async () => {
        if (!appliedView) return;
        const viewName = appliedView.name;
        setUpdating(true);
        try {
            await updateView({
                id: appliedView.id,
                filters: columnFilters,
                searchTerm,
                columnConfig: currentColumnConfig,
            });
            toast.success(t`View "${viewName}" updated`);
        } catch (error) {
            toast.error(t`Failed to update view "${viewName}"`, {
                description: getSavedViewErrorMessage(error),
            });
        } finally {
            setUpdating(false);
        }
    };
    // An empty ColumnConfig leaves the user's column order/visibility untouched —
    // the "All" tab only clears filters and search.
    const applyAllTab = () => handleApplyView([], {} as ColumnConfig, '');

    const inlineViews = allViews.slice(0, INLINE_TAB_LIMIT);
    const overflowViews = allViews.slice(INLINE_TAB_LIMIT);

    // The active "tab" is derived from filter state rather than owned by the
    // Tabs primitive: 'all' when unfiltered, the applied view's id while the
    // state matches it, or no tab at all when the state is unsaved or matches
    // an overflowed view.
    const activeTabValue = !hasActiveFilters ? 'all' : (highlightedViewId ?? null);
    const handleTabChange = (value: unknown) => {
        if (value === 'all') {
            applyAllTab();
            return;
        }
        const view = allViews.find(v => v.id === value);
        if (view) {
            applyView(view);
        }
    };

    return (
        <div className="flex flex-wrap items-center gap-1" data-testid="dt-views-tabs">
            <Tabs
                value={activeTabValue}
                onValueChange={handleTabChange}
                // The list scrolls sideways itself (a ScrollRow inside TabsList), so the root only
                // keeps it to the row's width.
                className="max-w-full min-w-0"
                onFocus={showFocusedTab}
            >
                <TabsList variant="line">
                    {/* The tab does not report a click while it is selected, for example after the
                        user cleared the filters of a view. The click still clears the applied view. */}
                    <TabsTrigger value="all" onClick={() => setAppliedViewId?.(undefined)}>
                        <Trans>All</Trans>
                    </TabsTrigger>
                    {inlineViews.map(view => (
                        <TabsTrigger key={view.id} value={view.id}>
                            {view.name}
                        </TabsTrigger>
                    ))}
                </TabsList>
            </Tabs>
            {overflowViews.length > 0 && (
                <DropdownMenu>
                    <DropdownMenuTrigger
                        render={
                            <button
                                type="button"
                                className={cn(
                                    'flex items-center gap-1 px-2 py-1 text-sm rounded-md text-muted-foreground whitespace-nowrap transition-colors hover:text-foreground',
                                    overflowViews.some(v => v.id === highlightedViewId) &&
                                        'text-foreground font-medium',
                                )}
                            />
                        }
                    >
                        <span className="flex items-center gap-1">
                            <Trans>More</Trans>
                            <ChevronDown className="h-3 w-3" />
                        </span>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                        {overflowViews.map(view => (
                            <DropdownMenuItem key={view.id} onClick={() => applyView(view)}>
                                {view.name}
                            </DropdownMenuItem>
                        ))}
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
            {showViewActions && (
                <div className="flex flex-wrap items-center gap-1">
                    <Chip variant="outline">
                        {canUpdateAppliedView ? <Trans>Unsaved changes</Trans> : <Trans>Unsaved view</Trans>}
                    </Chip>
                    {canUpdateAppliedView && (
                        <Button variant="secondary" size="xs" disabled={updating} onClick={handleUpdateView}>
                            <Trans>Update view</Trans>
                        </Button>
                    )}
                    <Button variant="secondary" size="xs" onClick={() => setSaveDialogOpen(true)}>
                        <Trans>Save</Trans>
                    </Button>
                </div>
            )}
            <DropdownMenu>
                <DropdownMenuTrigger
                    render={
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t`View options`}
                            // Its larger click area would cover the edge of the "Save" button.
                            data-hit-area={showViewActions ? 'visual' : undefined}
                        />
                    }
                >
                    <MoreHorizontal />
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuItem onClick={() => setUserSheetOpen(true)}>
                        <Trans>Manage my views</Trans>
                    </DropdownMenuItem>
                    {canManageGlobalViews && (
                        <DropdownMenuItem onClick={() => setGlobalSheetOpen(true)}>
                            <Trans>Manage global views</Trans>
                        </DropdownMenuItem>
                    )}
                </DropdownMenuContent>
            </DropdownMenu>
            <SaveViewDialog
                open={saveDialogOpen}
                onOpenChange={setSaveDialogOpen}
                filters={columnFilters}
                searchTerm={searchTerm}
            />
            <UserViewsSheet open={userSheetOpen} onOpenChange={setUserSheetOpen} />
            {canManageGlobalViews && (
                <GlobalViewsSheet open={globalSheetOpen} onOpenChange={setGlobalSheetOpen} />
            )}
        </div>
    );
};
