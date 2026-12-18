import { NavMenuItem, NavMenuSection } from '@/vdb/framework/nav-menu/nav-menu-extensions.js';

/**
 * How the sidebar draws one resolved section.
 *
 * - `link`: the section has one item. It is drawn as that item: a plain link with no
 *   chevron, titled after the item (Sales > Orders becomes "Orders").
 * - `group`: the section title links to `link`, its first item, and a chevron opens and
 *   closes `children`. When `link` carries the section's own title (Customers >
 *   Customers), it is the section's page and is left out of `children`. Without items,
 *   `link` is undefined and the title only opens and closes the group.
 */
export type NavSectionLink =
    | { kind: 'link'; item: NavMenuItem; title: string }
    | { kind: 'group'; link: NavMenuItem | undefined; children: NavMenuItem[] };

/**
 * Derives the sidebar shape of a section from its resolved items (permissions and
 * `isVisible` already applied). It runs at render time, not on the registered config,
 * because an extension can add items to a built-in section: a one-item section then
 * becomes a group again.
 */
export function getNavSectionLink(section: NavMenuSection): NavSectionLink {
    const items = section.items ?? [];
    if (items.length === 1) {
        const item = items[0];
        return { kind: 'link', item, title: item.title };
    }
    const link = items.at(0);
    const isSectionPage = link?.title === section.title;
    return {
        kind: 'group',
        link,
        children: isSectionPage ? items.slice(1) : items,
    };
}
