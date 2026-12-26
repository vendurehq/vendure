import type { LucideIcon } from 'lucide-react';

/**
 * @description
 * What the `onSelect` function of a {@link DashboardCommandPaletteItemDefinition} or a
 * {@link CommandPaletteSourceEntry} receives.
 * The palette has closed by the time it runs.
 *
 * @docsCategory extensions-api
 * @docsPage CommandPalette
 * @since 4.0.0
 */
export interface CommandPaletteSelectContext {
    /**
     * @description
     * Opens a Dashboard page, as a `url` entry does. Takes a path such as `'/products'`.
     */
    navigate: (url: string) => void;
}

/**
 * @description
 * The fields every {@link DashboardCommandPaletteItemDefinition} has, whether it opens a page
 * or runs an action.
 *
 * @docsCategory extensions-api
 * @docsPage CommandPalette
 * @since 4.0.0
 */
export interface DashboardCommandPaletteItemBase {
    /**
     * @description
     * A unique id for the entry. An entry registered later with the same id replaces it.
     */
    id: string;
    /**
     * @description
     * The text of the entry. Like a nav menu item title, it is passed through the
     * Dashboard's translations, so a message id of your extension's catalog works.
     */
    title: string;
    /**
     * @description
     * An optional icon, imported from `lucide-react`.
     */
    icon?: LucideIcon;
    /**
     * @description
     * More words the search matches, besides the title and the group heading. They are passed
     * through the Dashboard's translations. Each word of the search must start one of these
     * words, or be a part of a word of the title or of a keyword.
     */
    keywords?: string[];
    /**
     * @description
     * The group of the palette to list the entry in. The palette has one group per nav menu
     * section: use the id of a section (such as `'catalog'`, see `BUILT_IN_NAV_SECTION_IDS`,
     * or the id of one of your `navSections`) to list the entry with the pages of that
     * section. Any other value starts a group of its own, with the value as its heading.
     *
     * Without a group, the entry is listed with the top-level pages.
     */
    group?: string;
    /**
     * @description
     * The position of the entry among the extension entries of its group. A lower number
     * comes first. Entries without an order come last, sorted by title. Extension entries
     * always follow the pages of the nav menu.
     */
    order?: number;
    /**
     * @description
     * Restricts the entry to administrators with the given permission or permissions. The
     * administrator needs ANY of them on the active channel, as for a nav menu item.
     */
    requiresPermission?: string | string[];
}

/**
 * @description
 * A command palette entry that opens a page.
 *
 * @docsCategory extensions-api
 * @docsPage CommandPalette
 * @since 4.0.0
 */
export interface DashboardCommandPaletteLinkItem extends DashboardCommandPaletteItemBase {
    /**
     * @description
     * The page the entry opens, such as `'/products/new'` or `'/orders?state=PaymentSettled'`.
     */
    url: string;
    /**
     * @description
     * Not allowed: an entry that opens a page runs no action.
     */
    onSelect?: never;
}

/**
 * @description
 * A command palette entry that runs an action.
 *
 * @docsCategory extensions-api
 * @docsPage CommandPalette
 * @since 4.0.0
 */
export interface DashboardCommandPaletteActionItem extends DashboardCommandPaletteItemBase {
    /**
     * @description
     * The action the entry runs. The palette closes first. An error it throws, or a promise
     * it rejects, is logged to the console.
     */
    onSelect: (context: CommandPaletteSelectContext) => void | Promise<void>;
    /**
     * @description
     * Not allowed: an entry that runs an action opens no page.
     */
    url?: never;
}

/**
 * @description
 * An entry of the ⌘K command palette, added by a Dashboard extension. The palette lists it
 * next to the pages of the nav menu, and finds it by its title and keywords.
 *
 * An entry either opens a page (`url`, see {@link DashboardCommandPaletteLinkItem}) or runs
 * an action (`onSelect`, see {@link DashboardCommandPaletteActionItem}). The type accepts
 * exactly one of them.
 *
 * @example
 * ```ts
 * import { defineDashboardExtension } from '\@vendure/dashboard';
 * import { Star } from 'lucide-react';
 *
 * defineDashboardExtension({
 *     commandPaletteItems: [
 *         {
 *             id: 'pending-reviews',
 *             title: 'Pending reviews',
 *             icon: Star,
 *             keywords: ['moderation', 'ratings'],
 *             group: 'catalog',
 *             url: '/reviews?status=pending',
 *             requiresPermission: 'ReadCatalog',
 *         },
 *     ],
 * });
 * ```
 *
 * @docsCategory extensions-api
 * @docsPage CommandPalette
 * @docsWeight 0
 * @since 4.0.0
 */
export type DashboardCommandPaletteItemDefinition =
    | DashboardCommandPaletteLinkItem
    | DashboardCommandPaletteActionItem;

/**
 * @description
 * What the `search` function of a {@link DashboardCommandPaletteSourceDefinition} receives.
 *
 * @docsCategory extensions-api
 * @docsPage CommandPalette
 * @since 4.0.0
 */
export interface CommandPaletteSourceSearchOptions {
    /**
     * @description
     * The search text, without spaces at its start and end. It is empty when the palette
     * opens and when the administrator clears the field: return, for example, recent items
     * (see `abovePagesWithoutSearch`), or an empty array to show nothing.
     */
    search: string;
    /**
     * @description
     * The value of the picked option of the source's `filter`. Undefined when the source has
     * no filter, or "All" is picked.
     */
    filter?: string;
    /**
     * @description
     * Aborted when the result is no longer needed: the search or the filter changed, or the
     * palette closed. Pass it to `fetch` to cancel the request. The palette ignores the
     * result of an aborted search in any case.
     */
    signal: AbortSignal;
}

/**
 * @description
 * The fields every {@link CommandPaletteSourceEntry} has, whether it opens a page or runs an
 * action.
 *
 * @docsCategory extensions-api
 * @docsPage CommandPalette
 * @since 4.0.0
 */
export interface CommandPaletteSourceEntryBase {
    /**
     * @description
     * An id for the entry, unique within its group.
     */
    id: string;
    /**
     * @description
     * The text of the entry, such as the name of a record. It is shown as it is, without
     * translation.
     */
    title: string;
    /**
     * @description
     * A short text at the end of the row, such as a SKU or an email address. It is shown as it
     * is, without translation.
     */
    description?: string;
    /**
     * @description
     * An optional icon, imported from `lucide-react`.
     */
    icon?: LucideIcon;
    /**
     * @description
     * The URL of a small image, shown in place of the icon.
     */
    thumbnail?: string;
}

/**
 * @description
 * A result of a {@link DashboardCommandPaletteSourceDefinition}. Like an entry of
 * `commandPaletteItems`, it sets exactly one of `url` (the page it opens) and `onSelect` (the
 * action it runs).
 *
 * @docsCategory extensions-api
 * @docsPage CommandPalette
 * @since 4.0.0
 */
export type CommandPaletteSourceEntry = CommandPaletteSourceEntryBase &
    (
        | Pick<DashboardCommandPaletteLinkItem, 'url' | 'onSelect'>
        | Pick<DashboardCommandPaletteActionItem, 'url' | 'onSelect'>
    );

/**
 * @description
 * A group of results of a {@link DashboardCommandPaletteSourceDefinition}.
 *
 * @docsCategory extensions-api
 * @docsPage CommandPalette
 * @since 4.0.0
 */
export interface CommandPaletteSourceGroup {
    /**
     * @description
     * The heading of the group, passed through the Dashboard's translations. Without one, the
     * heading is the title of the source.
     */
    title?: string;
    /**
     * @description
     * The entries, in the order in which the palette lists them. A group without entries is
     * not shown.
     */
    items: CommandPaletteSourceEntry[];
}

/**
 * @description
 * An option of a {@link CommandPaletteSourceFilter}.
 *
 * @docsCategory extensions-api
 * @docsPage CommandPalette
 * @since 4.0.0
 */
export interface CommandPaletteSourceFilterOption {
    /**
     * @description
     * What `search` receives as `filter` while the option is picked.
     */
    value: string;
    /**
     * @description
     * The text of the option, passed through the Dashboard's translations.
     */
    label: string;
}

/**
 * @description
 * The filter of a {@link DashboardCommandPaletteSourceDefinition}: a row of options above the
 * results, of which one is always picked. The palette adds an "All" option in front. While
 * another option is picked, the palette shows only the results of this source, and the filters
 * of the other sources are hidden too. Each opening of the palette starts with "All".
 *
 * @docsCategory extensions-api
 * @docsPage CommandPalette
 * @since 4.0.0
 */
export interface CommandPaletteSourceFilter {
    /**
     * @description
     * The name of the filter for screen readers, such as `'Record type'`. It is passed through
     * the Dashboard's translations.
     */
    label: string;
    /**
     * @description
     * The options, or a function that returns them. The function runs each time the palette
     * opens, so it can include options that other extensions registered later.
     */
    options: CommandPaletteSourceFilterOption[] | (() => CommandPaletteSourceFilterOption[]);
}

/**
 * @description
 * A source of live results for the ⌘K command palette, added by a Dashboard extension. Use it
 * to find records which only the server knows. For a fixed entry, use
 * {@link DashboardCommandPaletteItemDefinition}.
 *
 * The palette lists the results after its pages, in the order in which the sources are
 * registered, and does not filter or sort them again. With `abovePagesWithoutSearch`, the
 * entries for an empty search come before the pages. Each source shows its own loading, empty
 * and error state, so a slow or failing source does not affect the rest of the palette.
 *
 * @example
 * ```ts
 * import { api, defineDashboardExtension } from '\@vendure/dashboard';
 * import { Star } from 'lucide-react';
 *
 * import { reviewSearchDocument } from './reviews.graphql';
 *
 * defineDashboardExtension({
 *     commandPaletteSources: [
 *         {
 *             id: 'reviews',
 *             title: 'Reviews',
 *             requiresPermission: 'ReadCatalog',
 *             search: async ({ search }) => {
 *                 if (!search) {
 *                     return [];
 *                 }
 *                 const { productReviews } = await api.query(reviewSearchDocument, { search });
 *                 return [
 *                     {
 *                         items: productReviews.items.map(review => ({
 *                             id: review.id,
 *                             title: review.summary,
 *                             description: review.authorName,
 *                             icon: Star,
 *                             url: `/reviews/${review.id}`,
 *                         })),
 *                     },
 *                 ];
 *             },
 *         },
 *     ],
 * });
 * ```
 *
 * @docsCategory extensions-api
 * @docsPage CommandPalette
 * @docsWeight 1
 * @since 4.0.0
 */
export interface DashboardCommandPaletteSourceDefinition {
    /**
     * @description
     * A unique id for the source. A source registered later with the same id replaces it.
     */
    id: string;
    /**
     * @description
     * The name of the source, such as `'Reviews'`. It is the heading of the source's loading,
     * empty and error state and of its groups without a title. It is passed through the
     * Dashboard's translations.
     */
    title: string;
    /**
     * @description
     * Returns the results for a search text. It runs when the palette opens (with an empty
     * text), a moment after the last keystroke, and when the administrator picks a filter
     * option or retries after an error.
     *
     * When it throws or rejects, the palette logs the error to the console and offers a retry.
     */
    search: (options: CommandPaletteSourceSearchOptions) => Promise<CommandPaletteSourceGroup[]>;
    /**
     * @description
     * Lets the administrator narrow the results of this source, for example to one type of
     * record.
     */
    filter?: CommandPaletteSourceFilter;
    /**
     * @description
     * Lists the entries that `search` returns for an empty text above the pages, for example
     * recent items. The first of them is then selected when the palette opens.
     *
     * When it opens, the palette waits up to 200 ms for these entries before it draws the list.
     * Entries that arrive later are listed below the pages, so that the pages do not move. Read
     * recent items from the browser's storage rather than from the server.
     *
     * The palette calls `search` with an empty text once for each opening, and shows the same
     * entries again when the administrator clears the search.
     *
     * @default false
     */
    abovePagesWithoutSearch?: boolean;
    /**
     * @description
     * For a source that often has no match. While a typed search loads, the palette shows no
     * heading and no placeholder rows for this source. When the search has no match, it shows no
     * "No results" row, and has no message for screen readers. The results appear when they
     * arrive, and the error state is still shown.
     *
     * While nothing else is listed and such a source still loads, the palette shows "Searching…"
     * and announces it to screen readers; "No results for …" follows when all sources have
     * answered.
     *
     * The loading state of an empty search is still shown. While an option of the source's
     * `filter` is picked, all states are shown, because the palette then shows only this source.
     *
     * @default false
     */
    hideNoResults?: boolean;
    /**
     * @description
     * Called when the administrator picks an entry of this source, before the entry opens its
     * page or runs its action. Use it, for example, to store recent items. The entry
     * does not wait for a promise it returns. An error it throws, or a promise it rejects, is
     * logged to the console, and the entry still opens.
     */
    onEntrySelected?: (entry: CommandPaletteSourceEntry) => void | Promise<void>;
    /**
     * @description
     * Restricts the source to administrators with the given permission or permissions. The
     * administrator needs ANY of them in the active scope, as for a nav menu item. `search` is
     * never called for an administrator without them.
     */
    requiresPermission?: string | string[];
}
