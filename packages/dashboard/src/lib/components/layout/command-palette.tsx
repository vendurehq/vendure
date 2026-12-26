import {
    Command,
    CommandDialog,
    CommandEmpty,
    CommandFooter,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandItemLabel,
    CommandList,
    CommandShortcut,
} from '@/vdb/components/ui/command.js';
import { Kbd } from '@/vdb/components/ui/kbd.js';
import { SearchTrigger, SearchTriggerProps } from '@/vdb/components/ui/search-trigger.js';
import {
    getCommandPaletteItems,
    getCommandPaletteSources,
} from '@/vdb/framework/command-palette/command-palette-extensions.js';
import {
    CommandPaletteSourceEntry,
    DashboardCommandPaletteSourceDefinition,
} from '@/vdb/framework/extension-api/types/command-palette.js';
import { useDashboardExtensions } from '@/vdb/framework/extension-api/use-dashboard-extensions.js';
import {
    getNavMenuConfig,
    NavMenuItem,
    NavMenuSection,
} from '@/vdb/framework/nav-menu/nav-menu-extensions.js';
import { useOpenCommandPalette } from '@/vdb/hooks/use-open-command-palette.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { CommandPaletteContext } from '@/vdb/providers/command-palette-context.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useNavigate } from '@tanstack/react-router';
import * as React from 'react';

import {
    buildCommandPaletteGroups,
    CommandPaletteItem,
    filterCommandPaletteGroups,
    isPermitted,
} from './command-palette-items.js';
import {
    CommandPaletteSourceAnnouncements,
    CommandPaletteSourceFilters,
    CommandPaletteSourceResults,
    CommandPaletteSourceState,
    getSourceRowValues,
    useCommandPaletteSources,
    useSourcePlaces,
} from './command-palette-sources.js';
import { useResolvedNavMenu } from './use-resolved-nav-menu.js';

/** Mod+K, with no other modifier, opens and closes the palette on every page. */
function isPaletteShortcut(event: KeyboardEvent) {
    return (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'k'
    );
}

// A stable empty list, so the memos below do not rerun on every render before extensions load.
const NO_SECTIONS: Array<NavMenuSection | NavMenuItem> = [];

/**
 * A minimum height equal to the maximum height that `CommandList` of `@vendure-io/ui` has in a
 * dialog (`in-data-command-palette:max-h-95`). The list then has one height while it waits for
 * its rows and after that.
 */
const FULL_LIST_HEIGHT = 'min-h-95';

/**
 * @description
 * Holds the ⌘K command palette of the Dashboard: the dialog and the Mod+K shortcut. The
 * Dashboard's app layout renders it, so an extension does not need to. The shortcut lives
 * here, not in a trigger, so it works on every page whatever the sidebar and the top bar
 * show.
 *
 * The palette lists the pages of the nav menu, the entries of `commandPaletteItems` and the
 * results of `commandPaletteSources` in `defineDashboardExtension`.
 *
 * @docsCategory extensions-api
 * @docsPage CommandPalette
 * @since 4.0.0
 */
export function CommandPaletteProvider({ children }: Readonly<{ children: React.ReactNode }>) {
    const { t } = useLingui();
    const [open, setOpen] = React.useState(false);
    // The open state as of the last change, so a shortcut right after a close reopens it.
    const openRef = React.useRef(false);
    // Each open starts a new search.
    const [session, setSession] = React.useState(0);

    const change = React.useCallback((next: boolean) => {
        if (next && !openRef.current) {
            setSession(current => current + 1);
        }
        openRef.current = next;
        setOpen(next);
    }, []);

    React.useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (!isPaletteShortcut(event)) {
                return;
            }
            // Some browsers focus their own search on Mod+K.
            event.preventDefault();
            if (!event.repeat) {
                change(!openRef.current);
            }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [change]);

    const openPalette = React.useCallback(() => change(true), [change]);

    return (
        <CommandPaletteContext.Provider value={openPalette}>
            {children}
            <CommandDialog
                title={t`Search the Dashboard`}
                description={t`Find pages and settings.`}
                open={open}
                onOpenChange={change}
            >
                <CommandPaletteBody key={session} onDone={() => change(false)} />
            </CommandDialog>
        </CommandPaletteContext.Provider>
    );
}

/**
 * @description
 * A search field which opens the ⌘K command palette. The Dashboard draws it at the top of
 * the sidebar; an extension can place another one, for example in the top bar as a toolbar
 * item. By default it becomes an icon button below 768px. It renders nothing outside a
 * {@link CommandPaletteProvider}.
 *
 * `className`, `collapse` and `aria-keyshortcuts` are passed to the design system's
 * `SearchTrigger`.
 *
 * @docsCategory extensions-api
 * @docsPage CommandPalette
 * @since 4.0.0
 */
export function CommandPaletteTrigger(
    props: Readonly<Pick<SearchTriggerProps, 'className' | 'collapse' | 'aria-keyshortcuts'>>,
) {
    const openPalette = useOpenCommandPalette();
    const { t } = useLingui();
    if (!openPalette) {
        return null;
    }
    return (
        <SearchTrigger
            label={t`Search`}
            aria-label={t`Search (command palette)`}
            onClick={openPalette}
            {...props}
        />
    );
}

function CommandPaletteBody({ onDone }: Readonly<{ onDone: () => void }>) {
    const { t, i18n } = useLingui();
    const navigate = useNavigate();
    const { extensionsLoaded } = useDashboardExtensions();
    const sections = extensionsLoaded ? getNavMenuConfig().sections : NO_SECTIONS;
    const resolved = useResolvedNavMenu(sections);
    const { hasPermissions } = usePermissions();
    const [search, setSearch] = React.useState('');
    const query = search.trim();
    const pages = React.useMemo(
        () =>
            buildCommandPaletteGroups(resolved, {
                extensionItems: extensionsLoaded ? getCommandPaletteItems() : [],
                hasPermissions,
                sectionTitles: new Map(sections.map(section => [section.id, section.title])),
            }),
        [resolved, extensionsLoaded, hasPermissions, sections],
    );
    const sources = React.useMemo(
        () =>
            extensionsLoaded
                ? getCommandPaletteSources().filter(source => isPermitted(source, hasPermissions))
                : [],
        [extensionsLoaded, hasPermissions],
    );
    const { states, isFiltered } = useCommandPaletteSources(sources, query);
    // A picked filter narrows the palette to the results of its source.
    const groups = isFiltered ? [] : filterCommandPaletteGroups(pages, query, id => i18n.t(id));

    const [value, setValue] = React.useState('');
    const rootRef = React.useRef<HTMLDivElement>(null);
    const inputRef = React.useRef<HTMLInputElement>(null);
    const places = useSourcePlaces(states, {
        isReady: extensionsLoaded,
        isEmptySearch: query === '' && !isFiltered,
    });
    const rowValues = places.isPending
        ? []
        : [
              ...places.above.flatMap(getSourceRowValues),
              ...groups.flatMap(group => group.items.map(item => item.id)),
              ...places.below.flatMap(getSourceRowValues),
          ];
    const rowKey = JSON.stringify(rowValues);

    // Each search starts at the top of the list.
    React.useLayoutEffect(() => {
        const list = rootRef.current?.querySelector('[cmdk-list]');
        if (list) {
            list.scrollTop = 0;
        }
    }, [query]);

    // Select the first row when nothing is selected, or the selected row is gone. Otherwise the
    // selection stays on its row while results arrive, so Enter opens what was selected before.
    // The first row can be a recent item above the pages: it is there when the rows are first
    // drawn, so it never replaces another selected row.
    React.useLayoutEffect(() => {
        if (!rowValues.includes(value)) {
            setValue(rowValues[0] ?? '');
            return;
        }
        // Results that arrive above the selected row can push it out of view.
        rootRef.current
            ?.querySelector('[cmdk-item][data-selected="true"]')
            ?.scrollIntoView({ block: 'nearest' });
        // Runs when the rows change or a new search clears the selection, not on each arrow key.
    }, [rowKey, value === '']);

    const open = (item: Pick<CommandPaletteItem, 'id' | 'url' | 'onSelect'>) => {
        onDone();
        if (item.onSelect) {
            const { onSelect } = item;
            // An extension's action must not break the palette: log what it throws.
            Promise.resolve()
                .then(() => onSelect({ navigate: url => void navigate({ to: url }) }))
                .catch((error: unknown) => {
                    console.error(`[Dashboard] The command palette entry "${item.id}" failed.`, error);
                });
        } else if (item.url) {
            void navigate({ to: item.url });
        }
    };

    const openSourceEntry = (
        source: DashboardCommandPaletteSourceDefinition,
        entry: CommandPaletteSourceEntry,
    ) => {
        const logError = (error: unknown) =>
            console.error(
                `[Dashboard] onEntrySelected of the command palette source "${source.id}" failed.`,
                error,
            );
        try {
            // Not awaited: the entry opens at once.
            Promise.resolve(source.onEntrySelected?.(entry)).catch(logError);
        } catch (error) {
            logError(error);
        }
        open(entry);
    };

    const sourceResults = (state: CommandPaletteSourceState) => (
        <CommandPaletteSourceResults
            key={state.source.id}
            state={state}
            onSelect={entry => openSourceEntry(state.source, entry)}
        />
    );
    // A source shows its own loading, error and empty state, unless it is `searching` or `idle`.
    const isListEmpty =
        query !== '' &&
        rowValues.length === 0 &&
        states.every(({ status }) => status === 'searching' || status === 'idle');
    let emptyMessage: React.ReactNode;
    if (isListEmpty) {
        emptyMessage = states.some(({ status }) => status === 'searching') ? (
            <Trans>Searching…</Trans>
        ) : (
            <Trans>No results for “{search}”.</Trans>
        );
    }

    return (
        <Command ref={rootRef} value={value} onValueChange={setValue} shouldFilter={false}>
            <CommandInput
                ref={inputRef}
                // The palette opens to type in: the search takes the focus, not the dialog.
                autoFocus
                aria-label={t`Search`}
                placeholder={sources.length > 0 ? t`Search the Dashboard` : t`Search pages and settings…`}
                value={search}
                onValueChange={next => {
                    setSearch(next);
                    setValue('');
                }}
            />
            <CommandPaletteSourceFilters states={states} onPointerPick={() => inputRef.current?.focus()} />
            <CommandList className={places.canWait ? FULL_LIST_HEIGHT : undefined}>
                {emptyMessage ? <CommandEmpty>{emptyMessage}</CommandEmpty> : null}
                {places.isPending ? null : (
                    <>
                        {places.above.map(sourceResults)}
                        {groups.map(group => (
                            <CommandGroup
                                key={group.id}
                                heading={group.title ? i18n.t(group.title) : undefined}
                            >
                                {group.items.map(item => (
                                    <CommandItem key={item.id} value={item.id} onSelect={() => open(item)}>
                                        {item.icon ? <item.icon /> : null}
                                        <CommandItemLabel>{i18n.t(item.title)}</CommandItemLabel>
                                        {item.shortcut ? (
                                            <CommandShortcut aria-hidden>
                                                G {item.shortcut.toUpperCase()}
                                            </CommandShortcut>
                                        ) : null}
                                    </CommandItem>
                                ))}
                            </CommandGroup>
                        ))}
                        {places.below.map(sourceResults)}
                    </>
                )}
            </CommandList>
            <CommandPaletteSourceAnnouncements states={states} emptyMessage={emptyMessage} />
            <CommandFooter>
                <span>
                    <Kbd>↑</Kbd>
                    <Kbd>↓</Kbd>
                    <Trans>Navigate</Trans>
                </span>
                <span>
                    <Kbd>↵</Kbd>
                    <Trans>Open</Trans>
                </span>
                <span>
                    <Kbd>Esc</Kbd>
                    <Trans>Close</Trans>
                </span>
            </CommandFooter>
        </Command>
    );
}
