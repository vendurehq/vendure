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
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import * as React from 'react';

/**
 * The navigation entries the current administrator sees: permissions and
 * `isVisible` predicates applied. The sidebar and the command palette both read it, so
 * they always list the same pages.
 */
export function useResolvedNavMenu(items: Array<NavMenuSection | NavMenuItem>) {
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
    // `ctx`, whose permissions are known once the scopes and the active scope have loaded.
    const { permissionsLoaded } = usePermissions();
    const { isLoading: scopeLoading } = useScope();
    const settled = permissionsLoaded && !scopeLoading && (!hasUserDependentRules || ready);
    const [remembered] = React.useState(readRememberedNavEntries);
    React.useEffect(() => {
        if (settled) rememberNavEntries(navMenuEntryIds(resolved));
    }, [settled, resolved]);

    return React.useMemo(
        () => (settled || !remembered ? resolved : rememberedNavMenu({ sections: items }, remembered)),
        [settled, remembered, resolved, items],
    );
}
