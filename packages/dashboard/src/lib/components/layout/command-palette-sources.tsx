import {
    CommandGroup,
    CommandItem,
    CommandItemDetail,
    CommandItemLabel,
} from '@/vdb/components/ui/command.js';
import { ScrollRow, ScrollRowViewport } from '@/vdb/components/ui/scroll-row.js';
import { SegmentedControl, SegmentedControlItem } from '@/vdb/components/ui/segmented-control.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { LoadingState } from '@/vdb/components/ui/state-views.js';
import {
    CommandPaletteSourceEntry,
    CommandPaletteSourceFilterOption,
    CommandPaletteSourceGroup,
    DashboardCommandPaletteSourceDefinition,
} from '@/vdb/framework/extension-api/types/command-palette.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueries } from '@tanstack/react-query';
import { useDebounce } from '@uidotdev/usehooks';
import { TriangleAlertIcon } from 'lucide-react';
import * as React from 'react';

const SEARCH_DEBOUNCE_MS = 300;

/** How long the pages wait for the sources that go above them, before they are drawn. */
const ABOVE_PAGES_WAIT_MS = 200;

/** The value of the "All" option. The options of the source are prefixed, so none can equal it. */
const ALL = 'all';
const OPTION_PREFIX = 'option:';

/** A source and its answer to the current search. */
export interface CommandPaletteSourceState {
    source: DashboardCommandPaletteSourceDefinition;
    /**
     * `searching`: the source loads, and shows no placeholder rows for it.
     * `idle`: the source found nothing, and shows no empty state for it.
     */
    status: 'loading' | 'searching' | 'error' | 'empty' | 'idle' | 'success';
    groups: CommandPaletteSourceGroup[];
    /** The options of the source's filter. Empty when it has none. */
    filterOptions: CommandPaletteSourceFilterOption[];
    filter: string | undefined;
    setFilter: (filter: string | undefined) => void;
    retry: () => void;
}

function resolveFilterOptions({ id, filter }: DashboardCommandPaletteSourceDefinition) {
    if (typeof filter?.options !== 'function') {
        return filter?.options ?? [];
    }
    try {
        return filter.options();
    } catch (error) {
        // eslint-disable-next-line no-console
        console.error(`[Dashboard] The filter of the command palette source "${id}" failed.`, error);
        return [];
    }
}

/**
 * Runs the sources for the search and returns their states. While a filter is picked, only its
 * source runs and is returned, and `isFiltered` is true.
 *
 * The search and the filter are part of the query key, so a late answer to an old search is
 * never shown for the current one.
 *
 * The answer of a source with `abovePagesWithoutSearch` to the empty search is kept while the
 * palette is open, so the list is complete at once when the administrator clears the search.
 */
export function useCommandPaletteSources(
    sources: DashboardCommandPaletteSourceDefinition[],
    search: string,
): { states: CommandPaletteSourceState[]; isFiltered: boolean } {
    const paletteId = React.useId();
    const [picked, setPicked] = React.useState<{ sourceId: string; filter: string }>();
    // The palette mounts its content on each opening, so the options are resolved each time
    const filterOptions = React.useMemo(
        () => new Map(sources.map(source => [source.id, resolveFilterOptions(source)])),
        [sources],
    );
    const debouncedSearch = useDebounce(search, SEARCH_DEBOUNCE_MS);
    const enabled = search === '' || search === debouncedSearch;

    const pickedSource = sources.find(source => source.id === picked?.sourceId);
    const filter = pickedSource && picked?.filter;
    const activeSources = pickedSource ? [pickedSource] : sources;

    const isEmptySearch = search === '' && filter === undefined;
    // Queries that stay mounted, so that their answers are not dropped while another search runs
    const keptSources = isEmptySearch ? [] : sources.filter(source => source.abovePagesWithoutSearch);

    const toQuery = (
        source: DashboardCommandPaletteSourceDefinition,
        options: { search: string; filter?: string; enabled: boolean },
    ) => ({
        queryKey: ['commandPaletteSource', paletteId, source.id, options.search, options.filter ?? null],
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
            try {
                const groups = await source.search({
                    search: options.search,
                    filter: options.filter,
                    signal,
                });
                return groups.filter(group => group.items.length > 0);
            } catch (error) {
                if (!signal.aborted) {
                    // eslint-disable-next-line no-console
                    console.error(`[Dashboard] The command palette source "${source.id}" failed.`, error);
                }
                throw error;
            }
        },
        enabled: options.enabled,
        // Opts out of `keepPreviousData`, which `app-providers.tsx` sets as the default of the
        // Dashboard's QueryClient: it would show the results of the previous search.
        placeholderData: undefined,
        // The palette offers a retry, so a failure shows at once
        retry: false,
        // A source may not need the network
        networkMode: 'always' as const,
        staleTime: Infinity,
        gcTime: 0,
        // The entries can hold functions and components
        structuralSharing: false,
    });

    // The active sources come first: the states below read their results by index
    const results = useQueries({
        queries: [
            ...activeSources.map(source => toQuery(source, { search, filter, enabled })),
            ...keptSources.map(source => toQuery(source, { search: '', enabled: true })),
        ],
    });

    const states = activeSources.map((source, index) => {
        const { data, isError, refetch } = results[index];
        // While its filter is picked, the source is all the palette shows, so it shows each state
        const isQuiet = filter === undefined && source.hideNoResults;
        let status: CommandPaletteSourceState['status'] = isQuiet && search !== '' ? 'searching' : 'loading';
        if (isError) {
            status = 'error';
        } else if (data?.length) {
            status = 'success';
        } else if (data) {
            status = isQuiet || isEmptySearch ? 'idle' : 'empty';
        }
        return {
            source,
            status,
            groups: data ?? [],
            filterOptions: filterOptions.get(source.id) ?? [],
            filter,
            setFilter: (next: string | undefined) =>
                setPicked(next === undefined ? undefined : { sourceId: source.id, filter: next }),
            retry: () => void refetch(),
        };
    });
    return { states, isFiltered: pickedSource !== undefined };
}

/**
 * Splits the states into those above and those below the pages. Only an empty search without a
 * picked filter (`isEmptySearch`) has sources above the pages: those with
 * `abovePagesWithoutSearch` that answered in time.
 *
 * `isPending` is true while the palette waits for them and must draw no rows. The time runs once,
 * from the moment the palette is ready (`isReady`), so a cleared search does not wait again.
 * After the first list the places are fixed until the palette closes: a source that answers
 * later goes below, so the pages do not move and Enter opens the row that was selected.
 */
export function useSourcePlaces(
    states: CommandPaletteSourceState[],
    { isReady, isEmptySearch }: { isReady: boolean; isEmptySearch: boolean },
) {
    const isActive = isReady && isEmptySearch;
    const [aboveIds, setAboveIds] = React.useState<string[]>();
    const [isTimeUp, setIsTimeUp] = React.useState(false);

    React.useEffect(() => {
        if (!isReady) {
            return;
        }
        const timeout = setTimeout(() => setIsTimeUp(true), ABOVE_PAGES_WAIT_MS);
        return () => clearTimeout(timeout);
    }, [isReady]);

    const candidates = isActive ? states.filter(({ source }) => source.abovePagesWithoutSearch) : [];
    // Set during the render, so that no other order is drawn before it
    if (isActive && !aboveIds && (isTimeUp || candidates.every(({ status }) => status !== 'loading'))) {
        setAboveIds(candidates.filter(({ status }) => status === 'success').map(({ source }) => source.id));
    }

    const isAbove = ({ source }: CommandPaletteSourceState) => isActive && !!aboveIds?.includes(source.id);
    return {
        isPending: isActive && !aboveIds,
        /** Whether the list can wait, so it needs a height that does not depend on its rows. */
        canWait: candidates.length > 0,
        above: states.filter(isAbove),
        below: states.filter(state => !isAbove(state)),
    };
}

function retryValue(source: DashboardCommandPaletteSourceDefinition) {
    return `source-retry:${source.id}`;
}

function entryValue(
    source: DashboardCommandPaletteSourceDefinition,
    groupIndex: number,
    entry: CommandPaletteSourceEntry,
) {
    // The index of the group, because a record can be in two groups, such as "Recent" and "Products"
    return `source:${source.id}:${groupIndex}:${entry.id}`;
}

/** The values of the rows that {@link CommandPaletteSourceResults} draws, in order. */
export function getSourceRowValues({ source, status, groups }: CommandPaletteSourceState): string[] {
    if (status === 'error') {
        return [retryValue(source)];
    }
    return groups.flatMap((group, index) => group.items.map(entry => entryValue(source, index, entry)));
}

/**
 * The filters of the sources, one row for each source that has one. They sit above the list,
 * because a listbox can hold only options.
 */
export function CommandPaletteSourceFilters({
    states,
    onPointerPick,
}: Readonly<{ states: CommandPaletteSourceState[]; onPointerPick: () => void }>) {
    const { i18n } = useLingui();
    const filtered = states.filter(({ filterOptions }) => filterOptions.length > 0);
    if (filtered.length === 0) {
        return null;
    }
    return (
        <div
            className="border-border flex flex-col gap-2 border-b px-4.5 py-2"
            onKeyDown={event => {
                // These keys belong to the filter here. The palette would move its selection or
                // open the selected entry.
                if (['Enter', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
                    event.stopPropagation();
                }
            }}
        >
            {filtered.map(({ source, filterOptions, filter, setFilter }) => (
                <div key={source.id} className="flex items-center gap-3">
                    <span className="text-muted-foreground shrink-0 text-xs font-medium">
                        {i18n.t(source.title)}
                    </span>
                    {/* A long list of options scrolls sideways: the hidden edge fades, and a mouse gets
                        scroll buttons. The padding keeps the focus ring inside the row. */}
                    <ScrollRow>
                        <ScrollRowViewport className="p-1">
                            <SegmentedControl
                                size="sm"
                                aria-label={i18n.t(source.filter?.label ?? '')}
                                value={filter === undefined ? ALL : OPTION_PREFIX + filter}
                                onValueChange={next => {
                                    const picked = String(next);
                                    setFilter(
                                        picked === ALL ? undefined : picked.slice(OPTION_PREFIX.length),
                                    );
                                }}
                                // `detail` is 0 for a click from the keyboard
                                onClick={event => event.detail > 0 && onPointerPick()}
                            >
                                <SegmentedControlItem value={ALL}>
                                    <Trans>All</Trans>
                                </SegmentedControlItem>
                                {filterOptions.map(option => (
                                    <SegmentedControlItem
                                        key={option.value}
                                        value={OPTION_PREFIX + option.value}
                                    >
                                        {i18n.t(option.label)}
                                    </SegmentedControlItem>
                                ))}
                            </SegmentedControl>
                        </ScrollRowViewport>
                    </ScrollRow>
                </div>
            ))}
        </div>
    );
}

/** The results of one source in the list of the palette, or its loading, error or empty state. */
export function CommandPaletteSourceResults({
    state: { source, status, groups, retry },
    onSelect,
}: Readonly<{ state: CommandPaletteSourceState; onSelect: (entry: CommandPaletteSourceEntry) => void }>) {
    const { i18n } = useLingui();
    const title = i18n.t(source.title);
    // The loading and empty rows are no options, so they are hidden from the listbox.
    // CommandPaletteSourceAnnouncements tells screen readers about the empty state.
    switch (status) {
        case 'searching':
        case 'idle':
            return null;
        case 'loading':
            return (
                <CommandGroup heading={title}>
                    <div aria-hidden>
                        <LoadingState className="gap-0">
                            {['w-40', 'w-52', 'w-32'].map(width => (
                                <div key={width} className="flex h-10 items-center gap-3 px-2.5">
                                    <Skeleton className="size-4" />
                                    <Skeleton className={`h-3.5 ${width}`} />
                                </div>
                            ))}
                        </LoadingState>
                    </div>
                </CommandGroup>
            );
        case 'error':
            // An option, not an ErrorState, so that the arrow keys and Enter reach the retry
            return (
                <CommandGroup heading={title}>
                    <CommandItem value={retryValue(source)} onSelect={retry}>
                        <TriangleAlertIcon className="text-destructive-text opacity-100" />
                        <CommandItemLabel>
                            <Trans>Could not load search results</Trans>
                        </CommandItemLabel>
                        <CommandItemDetail>
                            <Trans>Retry</Trans>
                        </CommandItemDetail>
                    </CommandItem>
                </CommandGroup>
            );
        case 'empty':
            return (
                <CommandGroup heading={title}>
                    <p aria-hidden className="text-muted-foreground flex h-10 items-center px-2.5 text-sm">
                        <Trans>No results</Trans>
                    </p>
                </CommandGroup>
            );
        case 'success':
            return groups.map((group, index) => (
                <CommandGroup key={index} heading={group.title ? i18n.t(group.title) : title}>
                    {group.items.map(entry => (
                        <CommandItem
                            key={entry.id}
                            value={entryValue(source, index, entry)}
                            onSelect={() => onSelect(entry)}
                        >
                            {entry.thumbnail ? (
                                <img
                                    src={entry.thumbnail}
                                    alt=""
                                    className="bg-muted size-6 shrink-0 rounded-sm object-cover"
                                />
                            ) : entry.icon ? (
                                <entry.icon />
                            ) : null}
                            <CommandItemLabel>{entry.title}</CommandItemLabel>
                            {entry.description ? (
                                <CommandItemDetail>{entry.description}</CommandItemDetail>
                            ) : null}
                        </CommandItem>
                    ))}
                </CommandGroup>
            ));
    }
}

/**
 * Tells screen readers which sources failed or found nothing, and what the palette shows in place
 * of an empty list.
 */
export function CommandPaletteSourceAnnouncements({
    states,
    emptyMessage,
}: Readonly<{ states: CommandPaletteSourceState[]; emptyMessage?: React.ReactNode }>) {
    const { t, i18n } = useLingui();
    return (
        <div role="status" className="sr-only">
            {states
                .filter(({ status }) => status === 'error' || status === 'empty')
                .map(({ source, status }) => (
                    <p key={source.id}>
                        {i18n.t(source.title)}:{' '}
                        {status === 'error' ? t`Could not load search results` : t`No results`}
                    </p>
                ))}
            {emptyMessage ? <p>{emptyMessage}</p> : null}
        </div>
    );
}
