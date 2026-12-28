import { NavMenuItem, NavMenuSection } from '@/vdb/framework/nav-menu/nav-menu-extensions.js';
import { BUILT_IN_NAV_ITEM_IDS, BUILT_IN_NAV_SECTION_IDS } from '@/vdb/framework/nav-menu/nav-menu-ids.js';

/**
 * One page in the Settings level of the sidebar, with the id of the section it is registered in,
 * so extension anchors (`locationId`, `parentLocationId`) stay the same as in the config.
 */
export interface SettingsLevelEntry {
    item: NavMenuItem;
    parentId?: string;
}

export interface SettingsLevelGroup {
    id: string;
    /** A message id, translated at render time like the titles in the nav config. */
    title: string;
    entries: SettingsLevelEntry[];
}

const STORE_GROUP_ID = 'store';
const SELLING_GROUP_ID = 'selling';
const ORGANIZATION_GROUP_ID = 'organization';
export const SETTINGS_MORE_GROUP_ID = 'more';

/**
 * How the built-in Settings section is split in the sidebar. This is drawing only: the items stay
 * registered in the `settings` section, so their ids, permissions, the command palette and the
 * breadcrumbs do not change. Items an extension adds to the section go in the last group, "More".
 */
const BUILT_IN_SETTINGS_GROUPS: Array<{ id: string; title: string; itemIds: string[] }> = [
    {
        id: STORE_GROUP_ID,
        title: /* i18n*/ 'Store',
        itemIds: [
            BUILT_IN_NAV_ITEM_IDS.Stores,
            BUILT_IN_NAV_ITEM_IDS.Markets,
            BUILT_IN_NAV_ITEM_IDS.SalesChannels,
            BUILT_IN_NAV_ITEM_IDS.CustomerPools,
        ],
    },
    {
        id: SELLING_GROUP_ID,
        title: /* i18n*/ 'Selling',
        itemIds: [
            BUILT_IN_NAV_ITEM_IDS.PaymentMethods,
            BUILT_IN_NAV_ITEM_IDS.ShippingMethods,
            BUILT_IN_NAV_ITEM_IDS.StockLocations,
            BUILT_IN_NAV_ITEM_IDS.TaxRates,
            BUILT_IN_NAV_ITEM_IDS.TaxCategories,
            BUILT_IN_NAV_ITEM_IDS.Zones,
            BUILT_IN_NAV_ITEM_IDS.Countries,
        ],
    },
    {
        id: ORGANIZATION_GROUP_ID,
        title: /* i18n*/ 'Organization',
        itemIds: [
            BUILT_IN_NAV_ITEM_IDS.Administrators,
            BUILT_IN_NAV_ITEM_IDS.Roles,
            BUILT_IN_NAV_ITEM_IDS.Sellers,
            BUILT_IN_NAV_ITEM_IDS.GlobalSettings,
        ],
    },
];

/**
 * Groups the resolved `bottom` entries of the nav menu (permissions and `isVisible` applied) for
 * the Settings level of the sidebar. `registeredEntries` is the nav config before those rules: a
 * section counts its registered items, so a page stays in its group whatever the admin may see.
 *
 * - the built-in Settings section, split into Store, Selling and Organization;
 * - every other section registered with more than one item (System, or a plugin section such as MCP Server),
 *   as a group titled after the section, in section order;
 * - "More": items an extension added to the Settings section, sections registered with one item,
 *   and top-level bottom items.
 *
 * Groups without entries are left out.
 */
export function getSettingsLevelGroups(
    bottomEntries: ReadonlyArray<NavMenuSection | NavMenuItem>,
    registeredEntries: ReadonlyArray<NavMenuSection | NavMenuItem>,
): SettingsLevelGroup[] {
    const registeredItemCount = (sectionId: string) => {
        const section = registeredEntries.find(entry => entry.id === sectionId);
        return section && 'items' in section ? (section.items?.length ?? 0) : 0;
    };
    const builtIn = BUILT_IN_SETTINGS_GROUPS.map(group => ({
        id: group.id,
        title: group.title,
        entries: [] as SettingsLevelEntry[],
    }));
    const sectionGroups: SettingsLevelGroup[] = [];
    const more: SettingsLevelEntry[] = [];

    for (const entry of bottomEntries) {
        if ('url' in entry) {
            more.push({ item: entry });
            continue;
        }
        const items = entry.items ?? [];
        if (entry.id === BUILT_IN_NAV_SECTION_IDS.Settings) {
            for (const item of items) {
                const index = BUILT_IN_SETTINGS_GROUPS.findIndex(group => group.itemIds.includes(item.id));
                if (index === -1) {
                    more.push({ item, parentId: entry.id });
                } else {
                    builtIn[index].entries.push({ item, parentId: entry.id });
                }
            }
            continue;
        }
        const entries = items.map(item => ({ item, parentId: entry.id }));
        if (registeredItemCount(entry.id) > 1) {
            // Prefixed: a plugin section may be called "store" or "more", like a built-in group.
            sectionGroups.push({ id: `section-${entry.id}`, title: entry.title, entries });
        } else {
            more.push(...entries);
        }
    }

    // Built-in items keep the order of the group map, whatever their `order` in the section.
    for (const [index, group] of builtIn.entries()) {
        const itemIds = BUILT_IN_SETTINGS_GROUPS[index].itemIds;
        group.entries.sort((a, b) => itemIds.indexOf(a.item.id) - itemIds.indexOf(b.item.id));
    }

    return [
        ...builtIn,
        ...sectionGroups,
        { id: SETTINGS_MORE_GROUP_ID, title: /* i18n*/ 'More', entries: more },
    ].filter(group => group.entries.length > 0);
}

/** The page the Settings entry opens: the first page of the first group the admin may see. */
export function getSettingsLandingItem(groups: SettingsLevelGroup[]): NavMenuItem | undefined {
    return groups[0]?.entries[0]?.item;
}

/** G S opens Settings. The Settings entry is drawn by the sidebar, not registered in the nav config. */
export const SETTINGS_SHORTCUT = 's';

/**
 * The Settings entry of the main level as a nav item: it opens the first Settings page the admin
 * may see, and G S opens it. Undefined when the admin may see no Settings page.
 */
export function getSettingsEntryItem(
    groups: SettingsLevelGroup[],
    title = /* i18n*/ 'Settings',
): NavMenuItem | undefined {
    const landing = getSettingsLandingItem(groups);
    return (
        landing && {
            id: BUILT_IN_NAV_SECTION_IDS.Settings,
            title,
            url: landing.url,
            shortcut: SETTINGS_SHORTCUT,
        }
    );
}

/**
 * The entries whose shortcuts work with G: the main level, the Settings entry and the pages of the
 * Settings level. `resolved` has the permissions applied, `registered` is the nav config.
 */
export function getNavigationShortcutEntries(
    resolved: ReadonlyArray<NavMenuSection | NavMenuItem>,
    registered: ReadonlyArray<NavMenuSection | NavMenuItem>,
): Array<NavMenuSection | NavMenuItem> {
    const groups = getSettingsLevelGroups(
        resolved.filter(entry => entry.placement === 'bottom'),
        registered,
    );
    const settingsSection = resolved.find(entry => entry.id === BUILT_IN_NAV_SECTION_IDS.Settings);
    const settingsEntry = getSettingsEntryItem(groups, settingsSection?.title);
    return [
        ...resolved.filter(entry => entry.placement === 'top'),
        ...(settingsEntry ? [settingsEntry] : []),
        ...groups.flatMap(group => group.entries.map(({ item }) => item)),
    ];
}
