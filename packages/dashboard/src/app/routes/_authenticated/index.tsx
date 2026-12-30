import { DateRangePicker } from '@/vdb/components/date-range-picker.js';
import { RoutePending } from '@/vdb/components/layout/route-pending.js';
import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { RefreshIcon } from '@/vdb/components/shared/refresh-icon.js';
import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { ButtonGroup } from '@/vdb/components/ui/button-group.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import type { GridLayout as GridLayoutType } from '@/vdb/components/ui/grid-layout.js';
import {
    compactLayouts,
    findNextAvailablePosition,
    GridLayout,
    insertWithReflow,
    tidyLayouts,
} from '@/vdb/components/ui/grid-layout.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/vdb/components/ui/tooltip.js';
import {
    buildInitialWidgetState,
    buildWidgetInstance,
    mergeHiddenWidgetIds,
} from '@/vdb/framework/dashboard-widget/insights-layout.js';
import {
    getDashboardWidget,
    getDashboardWidgetFilters,
    getVisibleDashboardWidgets,
} from '@/vdb/framework/dashboard-widget/widget-extensions.js';
import {
    DefinedDateRange,
    WidgetFiltersProvider,
} from '@/vdb/framework/dashboard-widget/widget-filters-context.js';
import { WidgetInstanceProvider } from '@/vdb/framework/dashboard-widget/widget-instance-context.js';
import {
    DashboardWidgetDefinition,
    DashboardWidgetInstance,
} from '@/vdb/framework/extension-api/types/widgets.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import {
    FullWidthPageBlock,
    Page,
    PageActionBar,
    PageBlock,
    PageLayout,
    PageTitle,
} from '@/vdb/framework/layout-engine/page-layout.js';
import { useInsightsRefresh } from '@/vdb/hooks/use-insights-refresh.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useIsMobile } from '@/vdb/hooks/use-mobile.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { cn } from '@/vdb/lib/utils.js';
import { z } from '@/vdb/lib/zod.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';
import { useLingui as useLinguiRuntime } from '@lingui/react';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, useRouter } from '@tanstack/react-router';
import { endOfDay, startOfMonth } from 'date-fns';
import { PlusIcon, Sparkles, SquarePen, XIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ALL_STORES_SEARCH, getStoreSearch, validateStoreSearch } from '../../common/store-search.js';

import { canShowHomeStoreTable, resolveHomeScope } from './components/home-store.js';
import { SetupChecklist, useLateFindingsToast, useSetupChecklist } from './components/setup-checklist.js';
import { StoreOverviewTable } from './components/store-overview-table.js';

// `?setup=true` opens the setup checklist, as the "Setup" item of the user menu does.
const homeSearchSchema = z.object({
    setup: z.boolean().optional().catch(undefined),
});

export const Route = createFileRoute('/_authenticated/')({
    // `?store=` names the Store which Home shows, as its table of Stores sets it
    validateSearch: (search: Record<string, unknown>) => ({
        ...homeSearchSchema.parse(search),
        ...validateStoreSearch(search),
    }),
    component: HomePage,
});

// Multi-instance widgets keep a unique instanceId; single-instance widgets keep instanceId === widgetId.
const generateInstanceId = (widgetId: string) => `${widgetId}:${crypto.randomUUID()}`;

const toGridLayout = (widget: DashboardWidgetInstance): GridLayoutType => ({
    ...widget.layout,
    i: widget.id,
});

const applyGridLayouts = (
    instances: DashboardWidgetInstance[],
    grid: GridLayoutType[],
): DashboardWidgetInstance[] =>
    instances.map(instance => {
        const layout = grid.find(g => g.i === instance.id);
        return layout
            ? {
                  ...instance,
                  layout: { ...instance.layout, x: layout.x, y: layout.y, w: layout.w, h: layout.h },
              }
            : instance;
    });

/** The pending view of the page, after the same delay the router waits before it shows one. */
function DelayedPending() {
    // The router fills in its own default when the app sets none
    const delay = useRouter().options.defaultPendingMs ?? 0;
    const [isShown, setIsShown] = useState(false);
    useEffect(() => {
        const timer = setTimeout(() => setIsShown(true), delay);
        return () => clearTimeout(timer);
    }, [delay]);
    return isShown ? (
        <div className="absolute inset-x-0 top-0">
            <RoutePending />
        </div>
    ) : null;
}

/**
 * Home works in one Store, which its widgets and the setup checklist show: see
 * {@link resolveHomeScope}.
 */
function HomePage() {
    const { store } = Route.useSearch();
    const navigate = Route.useNavigate();
    const { scope, coverage, stores } = useScope();
    // Home offers no "All Stores"
    const pickedStoreId = store === ALL_STORES_SEARCH ? undefined : store;
    const homeScope = resolveHomeScope({
        scope,
        coverage,
        pickedStoreId,
        firstStoreId: stores.items[0]?.id,
        storeCount: stores.totalItems,
    });
    const dropRefusedStore = useCallback(
        () => void navigate({ search: prev => ({ ...prev, store: undefined }), replace: true }),
        [navigate],
    );
    // Until the Stores are known, Home doesn't know whether it shows a Store of its own
    if (stores.isLoading && (scope?.kind === 'GLOBAL' || !!pickedStoreId)) {
        return (
            <div className="relative">
                <DelayedPending />
            </div>
        );
    }
    return (
        <LocalScopeProvider
            scope={homeScope}
            onScopeChange={next => navigate({ search: prev => ({ ...prev, store: getStoreSearch(next) }) })}
        >
            <RefusedHomeStore onRefused={dropRefusedStore} />
            <DashboardPage dashboardScope={scope} />
        </LocalScopeProvider>
    );
}

/**
 * Leaves a Store the server refuses, such as a deleted Store in a link, for the Store Home shows
 * without a pick. Home would otherwise work in the Dashboard's scope, also in All Stores.
 */
function RefusedHomeStore({ onRefused }: Readonly<{ onRefused: () => void }>) {
    const local = useLocalScope();
    const isRefused = !!local && !local.isCovered;
    useEffect(() => {
        if (isRefused) {
            onRefused();
        }
    }, [isRefused, onRefused]);
    return null;
}

function DashboardPage({ dashboardScope }: Readonly<{ dashboardScope: DashboardScope | undefined }>) {
    const search = Route.useSearch();
    const [widgets, setWidgets] = useState<DashboardWidgetInstance[]>([]);
    // Hidden widgets keep their layout so re-adding restores position/size.
    const [hiddenWidgets, setHiddenWidgets] = useState<DashboardWidgetInstance[]>([]);
    // Widget ids the user is permitted to see, captured on load so the save step
    // knows which widgets it "owns" when pruning removed instances.
    const [loadedWidgetIds, setLoadedWidgetIds] = useState<string[]>([]);
    const [editMode, setEditMode] = useState(false);
    const [isInitialized, setIsInitialized] = useState(false);
    const setupChecklist = useSetupChecklist(search.setup === true, isInitialized);
    const lateChecklistRef = useLateFindingsToast(setupChecklist);
    const prevEditModeRef = useRef(editMode);
    // The `settingsInitializedAt` value the draft was last built from. If the settings are
    // initialized again while editing, the draft predates the stored value and is not saved.
    const draftInitializedAtRef = useRef<number | null>(null);
    const [rebuildDraftRequest, setRebuildDraftRequest] = useState(0);
    const { t } = useLingui();
    const { i18n } = useLinguiRuntime();
    const [dateRange, setDateRange] = useState<DefinedDateRange>({
        from: startOfMonth(new Date()),
        to: endOfDay(new Date()),
    });
    // Session-only filter state seeded from each filter's defaultValue, shared with
    // widgets via WidgetFiltersProvider (useWidgetFilters().filters[id]).
    const widgetFilters = useMemo(() => getDashboardWidgetFilters(), []);
    const [filterValues, setFilterValues] = useState<Record<string, unknown>>(() =>
        Object.fromEntries(widgetFilters.map(filter => [filter.id, filter.defaultValue])),
    );

    const {
        settings,
        settingsReady,
        settingsInitializedAt,
        saveWidgetInstanceLayouts,
        setHiddenWidgets: persistHiddenWidgets,
        updateWidgetInstanceConfig,
    } = useUserSettings();
    const { hasPermissions } = usePermissions();

    // Polling is paused while editing so a background refetch can't disrupt a live edit.
    const { refresh, isRefreshing } = useInsightsRefresh({ enabled: !editMode });

    // Refs so the initializer/config-write handler read latest values without
    // becoming effect/callback dependencies (which would discard the unsaved draft).
    const settingsRef = useRef(settings);
    settingsRef.current = settings;
    const editModeRef = useRef(editMode);
    editModeRef.current = editMode;
    const widgetsRef = useRef(widgets);
    widgetsRef.current = widgets;
    const loadedWidgetIdsRef = useRef(loadedWidgetIds);
    loadedWidgetIdsRef.current = loadedWidgetIds;

    // Deliberately not reactive to `settings.widgetInstances`: config is persisted immediately
    // via `updateWidgetInstanceConfig`, and rebuilding here on those writes would wipe out the
    // unsaved edit-mode draft. Also skipped while editing to avoid corrupting a live edit
    // session from an out-of-band settings change (e.g. synced from another tab).
    useEffect(() => {
        if (!settingsReady || editModeRef.current) {
            return;
        }
        const visibleWidgets = getVisibleDashboardWidgets();
        const registered = visibleWidgets.filter(([, widget]) => {
            if (!widget.requiresPermissions || widget.requiresPermissions.length === 0) {
                return true;
            }
            return hasPermissions(widget.requiresPermissions);
        });
        const state = buildInitialWidgetState(settingsRef.current, registered, {
            someWidgetsFiltered: registered.length < visibleWidgets.length,
        });
        setWidgets(state.visible);
        setHiddenWidgets(state.hidden);
        setLoadedWidgetIds(state.loadedWidgetIds);
        setIsInitialized(true);
        draftInitializedAtRef.current = settingsInitializedAt;
    }, [settingsReady, settingsInitializedAt, rebuildDraftRequest, hasPermissions]);

    // Outside edit mode there's no Save step, so config is persisted right away (e.g. the
    // Metrics widget's Count/Total tab must survive a reload). While editing, it stays in
    // draft only and is committed together with the layout on "Save Layout".
    const handleConfigChange = useCallback(
        (instanceId: string, config: Record<string, unknown>) => {
            setWidgets(prev =>
                prev.map(widget => (widget.id === instanceId ? { ...widget, config } : widget)),
            );
            if (!editModeRef.current) {
                const target = widgetsRef.current.find(widget => widget.id === instanceId);
                const { widgetInstances, widgetLayout } = settingsRef.current;
                if (target && widgetInstances === undefined && widgetLayout === undefined) {
                    // The first saved instance turns off the default positions on the next load,
                    // so save every visible widget at the position it is shown at now.
                    saveWidgetInstanceLayouts(
                        widgetsRef.current.map(widget => ({
                            instanceId: widget.id,
                            widgetId: widget.widgetId,
                            layout: {
                                x: widget.layout.x,
                                y: widget.layout.y,
                                w: widget.layout.w,
                                h: widget.layout.h,
                            },
                            config: widget.id === instanceId ? config : widget.config,
                        })),
                        loadedWidgetIdsRef.current,
                    );
                } else if (target) {
                    updateWidgetInstanceConfig({
                        instanceId,
                        widgetId: target.widgetId,
                        layout: target.layout,
                        config,
                    });
                }
            }
        },
        [updateWidgetInstanceConfig, saveWidgetInstanceLayouts],
    );

    // Save layout when edit mode is turned off
    useEffect(() => {
        // Only save when transitioning from edit mode ON to OFF
        if (
            prevEditModeRef.current &&
            !editMode &&
            isInitialized &&
            draftInitializedAtRef.current !== settingsInitializedAt
        ) {
            // The settings were initialized from the server while editing, e.g. by a successful
            // read after a failed one. The draft was built from the previous value, so saving it
            // would replace the stored layout. Rebuild the draft from the stored value instead.
            setRebuildDraftRequest(request => request + 1);
        } else if (prevEditModeRef.current && !editMode && isInitialized) {
            // Includes hidden widgets so a hidden single-instance widget keeps its
            // position/size when re-added, and commits draft config atomically with layout.
            const layouts = [...widgets, ...hiddenWidgets].map(widget => ({
                instanceId: widget.id,
                widgetId: widget.widgetId,
                layout: {
                    x: widget.layout.x,
                    y: widget.layout.y,
                    w: widget.layout.w,
                    h: widget.layout.h,
                },
                config: widget.config,
            }));
            saveWidgetInstanceLayouts(layouts, loadedWidgetIds);
            // A widget is hidden when it has no visible instance left (single-instance
            // hidden, or a multi-instance widget's last instance removed).
            const visibleWidgetIds = new Set(widgets.map(widget => widget.widgetId));
            persistHiddenWidgets(
                mergeHiddenWidgetIds(
                    settingsRef.current.hiddenWidgets ?? [],
                    loadedWidgetIds,
                    visibleWidgetIds,
                ),
            );
        }

        // Update the ref for next render
        prevEditModeRef.current = editMode;
    }, [
        editMode,
        isInitialized,
        settingsInitializedAt,
        widgets,
        hiddenWidgets,
        loadedWidgetIds,
        saveWidgetInstanceLayouts,
        persistHiddenWidgets,
    ]);

    const handleLayoutChange = (layouts: GridLayoutType[]) => {
        setWidgets(prev =>
            prev.map((widget, i) => ({
                ...widget,
                layout: layouts[i] || widget.layout,
            })),
        );
    };

    const handleRemoveWidget = (instanceId: string) => {
        const target = widgets.find(widget => widget.id === instanceId);
        if (!target) {
            return;
        }
        setWidgets(prev => {
            const remaining = prev.filter(widget => widget.id !== instanceId);
            return applyGridLayouts(remaining, compactLayouts(remaining.map(toGridLayout)));
        });
        // Single-instance widgets are kept hidden (with their layout) so re-adding restores
        // position/size; multi-instance widgets are re-added as fresh instances, so discard.
        const definition = getDashboardWidget(target.widgetId);
        if (!definition?.allowMultipleInstances) {
            setHiddenWidgets(prev => [...prev, target]);
        }
    };

    // Reflows any widgets now overlapping the restored widget's saved space, rather than
    // overlapping them or dumping it at the next free slot.
    const handleAddWidget = (instanceId: string) => {
        const target = hiddenWidgets.find(widget => widget.id === instanceId);
        if (!target) {
            return;
        }
        setHiddenWidgets(prev => prev.filter(widget => widget.id !== instanceId));
        setWidgets(prev => {
            const combined = [...prev, target];
            return applyGridLayouts(combined, insertWithReflow(prev.map(toGridLayout), toGridLayout(target)));
        });
    };

    const handleTidy = () => {
        setWidgets(prev => applyGridLayouts(prev, tidyLayouts(prev.map(toGridLayout))));
    };

    const handleAddWidgetInstance = (widgetId: string) => {
        const definition = getDashboardWidget(widgetId);
        if (!definition) {
            return;
        }
        setWidgets(prev => {
            const instance = buildWidgetInstance(definition, generateInstanceId(widgetId));
            const pos = findNextAvailablePosition(
                { ...toGridLayout(instance), y: 0 },
                prev.map(toGridLayout),
            );
            instance.layout.x = pos.x;
            instance.layout.y = pos.y;
            return [...prev, instance];
        });
    };

    const renderWidget = (widget: DashboardWidgetInstance) => {
        const definition = getDashboardWidget(widget.widgetId);
        if (!definition) return null;
        const WidgetComponent = definition.component;

        return (
            <div key={widget.id} className="relative h-full w-full">
                {editMode && (
                    <Button
                        type="button"
                        variant="outline"
                        size="icon-xs"
                        aria-label={t`Remove widget`}
                        className="absolute -end-2 -top-2 z-20"
                        onMouseDown={event => event.stopPropagation()}
                        onClick={() => handleRemoveWidget(widget.id)}
                    >
                        <XIcon />
                    </Button>
                )}
                <WidgetInstanceProvider
                    value={{
                        instanceId: widget.id,
                        widgetId: widget.widgetId,
                        layout: {
                            x: widget.layout.x,
                            y: widget.layout.y,
                            w: widget.layout.w,
                            h: widget.layout.h,
                        },
                        config: widget.config,
                        setConfig: config => handleConfigChange(widget.id, config),
                    }}
                >
                    <WidgetComponent id={widget.id} config={widget.config} />
                </WidgetInstanceProvider>
            </div>
        );
    };

    // Always offered in the picker, even when already on the page, so more can be added.
    const multiInstanceWidgets = loadedWidgetIds
        .map(id => getDashboardWidget(id))
        .filter(
            (definition): definition is DashboardWidgetDefinition => !!definition?.allowMultipleInstances,
        );
    const hasPickerOptions = hiddenWidgets.length > 0 || multiInstanceWidgets.length > 0;

    const isMobile = useIsMobile();
    const { store, coverage } = useScope();
    const storeCount = useStoreCount();
    const storeCodeLabel = useStoreCodeLabel();
    const showsStoreTable = canShowHomeStoreTable({ scope: dashboardScope, coverage, storeCount });
    // An array, not a fragment, so PageActionBar sees each ActionBarItem.
    const filterControls = [
        <ActionBarItem key="date-range-picker" itemId="date-range-picker">
            <DateRangePicker dateRange={dateRange} onDateRangeChange={setDateRange} />
        </ActionBarItem>,
        ...widgetFilters.map(filter => {
            const FilterComponent = filter.component;
            return (
                <ActionBarItem key={filter.id} itemId={`widget-filter-${filter.id}`}>
                    <FilterComponent
                        value={filterValues[filter.id]}
                        onChange={value => setFilterValues(prev => ({ ...prev, [filter.id]: value }))}
                    />
                </ActionBarItem>
            );
        }),
    ];

    return (
        <Page pageId="insights">
            <PageTitle>
                <Trans>Home</Trans>
            </PageTitle>
            <PageActionBar>
                {!isMobile && filterControls}
                <ActionBarItem itemId="widget-actions">
                    {editMode ? (
                        <ButtonGroup>
                            <DropdownMenu>
                                <DropdownMenuTrigger render={<Button variant="outline" />}>
                                    <PlusIcon />
                                    <Trans>Add widget</Trans>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent>
                                    {hasPickerOptions ? (
                                        <>
                                            {hiddenWidgets.map(widget => {
                                                const definition = getDashboardWidget(widget.widgetId);
                                                return (
                                                    <DropdownMenuItem
                                                        key={widget.id}
                                                        onClick={() => handleAddWidget(widget.id)}
                                                    >
                                                        {definition
                                                            ? i18n.t(definition.name)
                                                            : widget.widgetId}
                                                    </DropdownMenuItem>
                                                );
                                            })}
                                            {multiInstanceWidgets.map(definition => (
                                                <DropdownMenuItem
                                                    key={definition.id}
                                                    onClick={() => handleAddWidgetInstance(definition.id)}
                                                >
                                                    {i18n.t(definition.name)}
                                                </DropdownMenuItem>
                                            ))}
                                        </>
                                    ) : (
                                        <DropdownMenuItem disabled>
                                            <Trans>No widgets to add</Trans>
                                        </DropdownMenuItem>
                                    )}
                                </DropdownMenuContent>
                            </DropdownMenu>
                            <Button variant="outline" disabled={widgets.length === 0} onClick={handleTidy}>
                                <Sparkles />
                                <Trans>Tidy</Trans>
                            </Button>
                        </ButtonGroup>
                    ) : (
                        <ButtonGroup>
                            <Button
                                variant="outline"
                                onClick={refresh}
                                disabled={isRefreshing}
                                aria-busy={isRefreshing}
                            >
                                <RefreshIcon spinning={isRefreshing} />
                                <Trans>Refresh</Trans>
                            </Button>
                            <Tooltip>
                                <TooltipTrigger
                                    render={
                                        <Button
                                            variant="outline"
                                            size="icon"
                                            aria-label={t`Edit layout`}
                                            onClick={() => setEditMode(true)}
                                        />
                                    }
                                >
                                    <SquarePen />
                                </TooltipTrigger>
                                <TooltipContent>
                                    <Trans>Edit layout</Trans>
                                </TooltipContent>
                            </Tooltip>
                        </ButtonGroup>
                    )}
                </ActionBarItem>
                {editMode && (
                    <ActionBarItem itemId="edit-layout-button">
                        <Button onClick={() => setEditMode(false)}>
                            <Trans>Save Layout</Trans>
                        </Button>
                    </ActionBarItem>
                )}
            </PageActionBar>
            <div className="relative">
                {setupChecklist.isWaiting && <DelayedPending />}
                {/*
                    Hidden, not left out: the widgets mount and load their data while the first setup
                    check runs, and show where they stay. Every element is hidden: some set their own
                    visibility, which wins over the one they inherit.
                */}
                <div
                    inert={setupChecklist.isWaiting}
                    className={cn(setupChecklist.isWaiting && 'invisible **:invisible!')}
                >
                    <PageLayout>
                        {/* The keys keep the widgets mounted when the checklist appears or goes away. */}
                        {/*
                            The mobile action bar shows only its last item, so the filters get their own
                            row, above everything they change.
                        */}
                        {isMobile && (
                            <FullWidthPageBlock key="home-filters" blockId="filters">
                                <div className="flex flex-wrap gap-2">{filterControls}</div>
                            </FullWidthPageBlock>
                        )}
                        {showsStoreTable && (
                            <PageBlock
                                key="home-stores"
                                column="full"
                                blockId="stores"
                                title={<Trans>Stores at a glance</Trans>}
                                description={
                                    <Trans>
                                        Each Store reports in its own currency. Select one to see its trend
                                        below.
                                    </Trans>
                                }
                            >
                                <StoreOverviewTable dateRange={dateRange} />
                            </PageBlock>
                        )}
                        {setupChecklist.visible && !setupChecklist.isLate && (
                            <FullWidthPageBlock key="home-setup-checklist" blockId="setup-checklist">
                                <SetupChecklist state={setupChecklist} dashboardScope={dashboardScope} />
                            </FullWidthPageBlock>
                        )}
                        <FullWidthPageBlock key="home-widgets" blockId="widgets">
                            {/* The widgets don't name the Store they show */}
                            {showsStoreTable && (
                                <h2 className="mb-3 text-style-section-title" data-testid="home-store">
                                    {store ? (
                                        <>
                                            {storeCodeLabel(store.code)}{' '}
                                            <span className="text-muted-foreground">
                                                {store.defaultMarket.currencyCode}
                                            </span>
                                        </>
                                    ) : (
                                        // The line keeps its height while the Store loads
                                        <Skeleton className="inline-block h-[1em] w-40 align-middle" />
                                    )}
                                </h2>
                            )}
                            <div className="w-full">
                                {!isInitialized ? null : widgets.length > 0 ? (
                                    <WidgetFiltersProvider filters={{ dateRange, filters: filterValues }}>
                                        <GridLayout
                                            layouts={widgets.map(w => ({ ...w.layout, i: w.id }))}
                                            onLayoutChange={handleLayoutChange}
                                            cols={12}
                                            rowHeight={100}
                                            isDraggable={editMode}
                                            isResizable={editMode}
                                            className="min-h-[400px]"
                                            gutter={10}
                                        >
                                            {
                                                widgets
                                                    .map(widget => renderWidget(widget))
                                                    .filter(Boolean) as React.ReactElement[]
                                            }
                                        </GridLayout>
                                    </WidgetFiltersProvider>
                                ) : (
                                    <div
                                        className="flex items-center justify-center text-center text-muted-foreground"
                                        style={{ height: '400px' }}
                                    >
                                        {editMode ? (
                                            <Trans>
                                                All widgets are hidden. Use the "Add widget" button to add
                                                them back.
                                            </Trans>
                                        ) : (
                                            <Trans>
                                                No widgets to display. Use "Edit Layout" to add widgets.
                                            </Trans>
                                        )}
                                    </div>
                                )}
                            </div>
                        </FullWidthPageBlock>
                        {/* A key of its own: with the key of the card above, React would move the widgets. */}
                        {setupChecklist.isLate && (
                            <FullWidthPageBlock key="home-late-setup-checklist" blockId="setup-checklist">
                                <SetupChecklist
                                    state={setupChecklist}
                                    dashboardScope={dashboardScope}
                                    ref={lateChecklistRef}
                                />
                            </FullWidthPageBlock>
                        )}
                    </PageLayout>
                </div>
            </div>
        </Page>
    );
}
