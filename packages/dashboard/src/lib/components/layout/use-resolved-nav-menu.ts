import { NavMenuItem, NavMenuSection } from '@/vdb/framework/nav-menu/nav-menu-extensions.js';
import {
    readRememberedNavEntries,
    rememberNavEntries,
} from '@/vdb/framework/nav-menu/remembered-nav-menu.js';
import {
    navMenuEntryIds,
    rememberedNavMenu,
    resolveNavMenu,
} from '@/vdb/framework/nav-menu/resolve-nav-menu.js';
import { useDashboardUserContext } from '@/vdb/hooks/use-dashboard-user-context.js';
import * as React from 'react';

const NO_ENTRIES: Array<NavMenuSection | NavMenuItem> = [];

/**
 * The navigation entries the current administrator sees: permissions and
 * `isVisible` predicates applied. The sidebar and the command palette both read it, so
 * they always list the same pages.
 *
 * While the permissions are unknown, the sidebar shows the entries of the last visit
 * (`remembered`). A command must not run then, so the palette and the shortcuts take `none`.
 */
export function useResolvedNavMenu(
    items: Array<NavMenuSection | NavMenuItem>,
    { whilePending = 'remembered' }: { whilePending?: 'remembered' | 'none' } = {},
) {
    // With no isVisible predicate anywhere, the resolved output cannot depend on
    // administrator custom fields, so a vanilla install skips that request entirely.
    const hasUserDependentRules = React.useMemo(
        () =>
            items.some(
                entry =>
                    entry.isVisible !== undefined ||
                    ('items' in entry && (entry.items ?? []).some(i => i.isVisible !== undefined)),
            ),
        [items],
    );

    const { ctx, ready } = useDashboardUserContext({ includeCustomFields: hasUserDependentRules });

    const resolved = React.useMemo(
        () =>
            resolveNavMenu({ sections: items }, ctx, {
                // Withhold only the entries with a predicate until the context has
                // loaded: a rule reading customFields would otherwise briefly see them
                // absent. Everything else renders immediately.
                userContextPending: hasUserDependentRules && !ready,
            }),
        [items, ctx, ready, hasUserDependentRules],
    );

    // Until the permissions load, every entry that requires one would be hidden,
    // and appear a moment later: the sections below would move down. The entries
    // of the last visit stand in for them meanwhile. The menu is resolved from
    // `ctx`, whose permissions are known once it has the active scope.
    const settled = !!ctx.scope && (!hasUserDependentRules || ready);
    const [remembered] = React.useState(readRememberedNavEntries);
    React.useEffect(() => {
        if (settled) rememberNavEntries(navMenuEntryIds(resolved));
    }, [settled, resolved]);

    return React.useMemo(() => {
        if (!settled && whilePending === 'none') {
            return NO_ENTRIES;
        }
        return settled || !remembered ? resolved : rememberedNavMenu({ sections: items }, remembered);
    }, [settled, whilePending, remembered, resolved, items]);
}
