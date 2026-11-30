import { NavMenuItem, NavMenuSection } from '@/vdb/framework/nav-menu/nav-menu-extensions.js';
import { getLockedNavItemCapability } from '@/vdb/framework/platform-promotion/register-locked-navigation.js';

/**
 * How the sidebar draws one resolved section.
 *
 * - `link`: the section has one item. It is drawn as that item: a plain link with no
 *   chevron, titled after the item (Sales > Orders becomes "Orders"). A locked Platform
 *   item keeps the section's title: the section names the product it promotes
 *   (Approvals > Inbox stays "Approvals").
 * - `group`: the section title links to `link`, its first item that is not a locked
 *   Platform item, and a chevron opens and closes `children`. When `link` carries the
 *   section's own title (Customers > Customers), it is the section's page and is left
 *   out of `children`. Without such an item, `link` is undefined and the title only
 *   opens and closes the group.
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
        return { kind: 'link', item, title: getLockedNavItemCapability(item) ? section.title : item.title };
    }
    const link = items.find(item => !getLockedNavItemCapability(item));
    const isSectionPage = link === items[0] && link?.title === section.title;
    return {
        kind: 'group',
        link,
        children: isSectionPage ? items.slice(1) : items,
    };
}
