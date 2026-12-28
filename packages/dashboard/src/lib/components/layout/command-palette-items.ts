import {
    CommandPaletteSelectContext,
    DashboardCommandPaletteItemDefinition,
} from '@/vdb/framework/extension-api/types/command-palette.js';
import { NavMenuItem, NavMenuSection } from '@/vdb/framework/nav-menu/nav-menu-extensions.js';
import type { LucideIcon } from 'lucide-react';

import { buildShortcutMap } from './navigation-shortcuts.js';

/**
 * A row of the command palette: a page of the nav menu, or an entry an extension added.
 * Titles are untranslated message ids. A row has a `url` or an `onSelect`.
 */
export interface CommandPaletteItem {
    /** Unique across the palette: extension entries are prefixed, so they never clash with a page. */
    id: string;
    title: string;
    url?: string;
    onSelect?: (context: CommandPaletteSelectContext) => void | Promise<void>;
    icon?: LucideIcon;
    /** The title of the section the page sits in, for search. */
    sectionTitle?: string;
    /** More words the search matches. */
    keywords?: string[];
    /** The second key of the `G` navigation chord, when the page has a valid one. */
    shortcut?: string;
}

export interface CommandPaletteGroup {
    id: string;
    /** The section title, or undefined for the pages that sit at the top level of the menu. */
    title?: string;
    items: CommandPaletteItem[];
}

const TOP_LEVEL_GROUP_ID = 'top-level';

export interface CommandPaletteExtensionOptions {
    /** The entries extensions added. */
    extensionItems?: DashboardCommandPaletteItemDefinition[];
    /** Whether the administrator holds ANY of the given permissions on the active channel. */
    hasPermissions?: (permissions: string[]) => boolean;
    /**
     * The titles of all nav sections by id, before permissions apply, so an entry whose group
     * is a section the administrator cannot see still gets that section's heading.
     */
    sectionTitles?: ReadonlyMap<string, string>;
    /** Whether the pages show their `G` shortcut. On by default. */
    showShortcuts?: boolean;
}

/**
 * Turns the resolved navigation menu into the groups of the command palette: one group for
 * the top-level pages, then one group per section, in sidebar order. A shortcut is shown only
 * when the `G` chord accepts it, so the hint never names a key that does nothing.
 *
 * Extension entries the administrator has the permissions for are then added: see
 * {@link addExtensionItems}.
 */
export function buildCommandPaletteGroups(
    resolved: Array<NavMenuSection | NavMenuItem>,
    {
        extensionItems = [],
        hasPermissions = () => true,
        sectionTitles,
        showShortcuts = true,
    }: CommandPaletteExtensionOptions = {},
): CommandPaletteGroup[] {
    const groups = buildNavGroups(resolved, showShortcuts);
    const permitted = extensionItems.filter(item => isPermitted(item, hasPermissions));
    return addExtensionItems(groups, permitted, sectionTitles);
}

/** Whether the administrator holds ANY of the permissions an entry or a source requires. */
export function isPermitted(
    { requiresPermission }: { requiresPermission?: string | string[] },
    hasPermissions: (permissions: string[]) => boolean,
) {
    if (!requiresPermission) {
        return true;
    }
    return hasPermissions(Array.isArray(requiresPermission) ? requiresPermission : [requiresPermission]);
}

/** Scripts whose words are not separated by spaces, or are too short for {@link MIN_PART_LENGTH}. */
const DENSE_SCRIPT =
    /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}]/u;

/** The shortest search word that also matches inside a word, not only at its start. */
const MIN_PART_LENGTH = 3;

/** The words of a text, without case, accents and full-width forms. */
function toWords(text: string): string[] {
    const normalized = text
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '');
    return normalized.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

/** Whether the search word starts a word of the text. "pricelist" also starts "Price lists". */
function startsWord(words: string[], searchWord: string) {
    return words.some((_, index) => words.slice(index).join('').startsWith(searchWord));
}

function isPartOfWord(words: string[], searchWord: string) {
    return (
        (searchWord.length >= MIN_PART_LENGTH || DENSE_SCRIPT.test(searchWord)) &&
        words.some(word => word.includes(searchWord))
    );
}

/**
 * How well an item matches the words of a search, or 0 when one of them does not match. Each
 * word must start a word of the title, a keyword or the section title, or be a part of a word
 * of the title or a keyword. The words can be in any order.
 *
 * For a search of one word, the scores are, best first:
 * - 6: the search is the whole title
 * - 5: the title starts with the search
 * - 4, 3, 2: the search starts a word of the title, of a keyword, of the section title
 * - 1: the search is a part of a word of the title or of a keyword
 *
 * For more words, the scores of the words (4 to 1) are added up. The extra 2 or 1 for the
 * title is added once, when the words together are the title or its start.
 */
function scoreItem(item: CommandPaletteItem, searchWords: string[], translate: (id: string) => string) {
    const title = toWords(translate(item.title));
    const keywords = (item.keywords ?? []).map(keyword => toWords(translate(keyword)));
    const section = toWords(item.sectionTitle ? translate(item.sectionTitle) : '');
    const scores = searchWords.map((word): number => {
        if (startsWord(title, word)) {
            return 4;
        }
        if (keywords.some(keyword => startsWord(keyword, word))) {
            return 3;
        }
        if (startsWord(section, word)) {
            return 2;
        }
        return [title, ...keywords].some(words => isPartOfWord(words, word)) ? 1 : 0;
    });
    if (scores.length === 0 || scores.includes(0)) {
        return 0;
    }
    const wholeTitle = title.join('');
    const wholeSearch = searchWords.join('');
    const bonus = wholeTitle === wholeSearch ? 2 : wholeTitle.startsWith(wholeSearch) ? 1 : 0;
    return scores.reduce((sum, score) => sum + score, bonus);
}

/**
 * Keeps the items that match the search closely (see {@link scoreItem}), best match first, and
 * orders the groups by their best match. The filter built into cmdk's `Command` accepts letters
 * that are far apart, and would filter and reorder the results of the command palette sources.
 */
export function filterCommandPaletteGroups(
    groups: CommandPaletteGroup[],
    search: string,
    translate: (messageId: string) => string,
): CommandPaletteGroup[] {
    if (!search) {
        return groups;
    }
    const searchWords = toWords(search);
    return groups
        .map(group => {
            const matches = group.items
                .map(item => ({ item, score: scoreItem(item, searchWords, translate) }))
                .filter(match => match.score > 0)
                .sort((a, b) => b.score - a.score);
            return {
                group: { ...group, items: matches.map(match => match.item) },
                score: matches[0]?.score ?? 0,
            };
        })
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .map(({ group }) => group);
}

/** Sorts by `order` ascending, entries without one last, then by title. */
function sortByOrder(a: DashboardCommandPaletteItemDefinition, b: DashboardCommandPaletteItemDefinition) {
    const orderA = a.order ?? Number.MAX_SAFE_INTEGER;
    const orderB = b.order ?? Number.MAX_SAFE_INTEGER;
    return orderA === orderB ? a.title.localeCompare(b.title) : orderA - orderB;
}

/**
 * Adds extension entries after the pages of their group. A `group` that is the id of a nav
 * section joins that section's group; any other value makes a group of its own, after the
 * nav groups, in the order the groups first appear. Its heading is the title of the nav
 * section with that id when there is one (hidden from this administrator), else the value
 * itself. An entry without a group joins the
 * top-level pages, whose group is created at the top when the menu has none.
 */
function addExtensionItems(
    navGroups: CommandPaletteGroup[],
    items: DashboardCommandPaletteItemDefinition[],
    sectionTitles?: ReadonlyMap<string, string>,
): CommandPaletteGroup[] {
    if (items.length === 0) {
        return navGroups;
    }
    const groups = navGroups.map(group => ({ ...group, items: [...group.items] }));
    const findOrCreate = (groupId: string | undefined) => {
        const id = groupId ?? TOP_LEVEL_GROUP_ID;
        let group = groups.find(g => g.id === id);
        if (!group) {
            group = {
                id,
                title: groupId === undefined ? undefined : (sectionTitles?.get(groupId) ?? groupId),
                items: [],
            };
            if (groupId === undefined) {
                groups.unshift(group);
            } else {
                groups.push(group);
            }
        }
        return group;
    };
    for (const item of [...items].sort(sortByOrder)) {
        const group = findOrCreate(item.group);
        group.items.push({
            id: `extension:${item.id}`,
            title: item.title,
            url: item.url,
            onSelect: item.onSelect,
            icon: item.icon,
            sectionTitle: group.title,
            keywords: item.keywords,
        });
    }
    return groups;
}

function buildNavGroups(
    resolved: Array<NavMenuSection | NavMenuItem>,
    showShortcuts: boolean,
): CommandPaletteGroup[] {
    // The sidebar order: the top placement, then the bottom one. Entries with neither
    // do not show in the sidebar, so they do not show here.
    const ordered = [
        ...resolved.filter(entry => entry.placement === 'top'),
        ...resolved.filter(entry => entry.placement === 'bottom'),
    ];
    // The same shortcut map as the chord handler in the sidebar.
    const shortcutMap = buildShortcutMap(ordered);
    const shortcutOf = (item: NavMenuItem) =>
        showShortcuts && item.shortcut && shortcutMap.get(item.shortcut) === item ? item.shortcut : undefined;
    const topLevel: CommandPaletteItem[] = [];
    const sections: CommandPaletteGroup[] = [];
    for (const entry of ordered) {
        if (!('items' in entry)) {
            if ('url' in entry && entry.url) {
                topLevel.push({
                    id: entry.id,
                    title: entry.title,
                    url: entry.url,
                    icon: entry.icon,
                    shortcut: shortcutOf(entry),
                });
            }
            continue;
        }
        const items = (entry.items ?? []).map(item => ({
            id: item.id,
            title: item.title,
            url: item.url,
            icon: item.icon ?? entry.icon,
            sectionTitle: entry.title,
            shortcut: shortcutOf(item),
        }));
        if (items.length > 0) {
            sections.push({ id: entry.id, title: entry.title, items });
        }
    }
    return topLevel.length > 0 ? [{ id: TOP_LEVEL_GROUP_ID, items: topLevel }, ...sections] : sections;
}
