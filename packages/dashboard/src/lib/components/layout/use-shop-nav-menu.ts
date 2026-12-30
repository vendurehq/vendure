import type { NavMenuItem, NavMenuSection } from '@/vdb/framework/nav-menu/nav-menu-extensions.js';
import { BUILT_IN_NAV_ITEM_IDS } from '@/vdb/framework/nav-menu/nav-menu-ids.js';
import {
    readRememberedUnusedNavEntries,
    rememberUnusedNavEntries,
} from '@/vdb/framework/nav-menu/remembered-nav-menu.js';
import {
    getUnusedNavEntryIds,
    SHOP_SIZE_NAV_ENTRY_IDS,
    withoutUnusedNavEntries,
} from '@/vdb/framework/nav-menu/unused-nav-entries.js';
import { api } from '@/vdb/graphql/api.js';
import { scopeSummaryDocument } from '@/vdb/graphql/scope.graphql.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useHasOnlyStore } from '@/vdb/hooks/use-store-count.js';
import { getScopeKey } from '@/vdb/utils/scope.js';
import { useQuery } from '@tanstack/react-query';
import * as React from 'react';

const NO_IDS: string[] = [];

/**
 * The built-in entries that the shop has no use for yet. Until the numbers of the shop and the
 * permissions are known, these are the entries of the last visit, so that none comes in or goes away
 * after the first render.
 */
function useUnusedNavEntryIds(): string[] {
    const { scope } = useScope();
    const { hasPermissions, hasGlobalPermissions, permissionsLoaded } = usePermissions();
    // The numbers that the staff of a Seller gets don't say how large the shop is
    const isSeller = scope?.kind === 'SELLER';
    const { data: summary, isError } = useQuery({
        queryKey: ['scopeSummary', getScopeKey(scope)],
        queryFn: () => api.query(scopeSummaryDocument).then(result => result.scopeSummary),
        enabled: !!scope && !isSeller,
    });
    const known = React.useMemo(
        () =>
            summary && permissionsLoaded
                ? getUnusedNavEntryIds(summary, { hasPermissions, hasGlobalPermissions })
                : undefined,
        [summary, permissionsLoaded, hasPermissions, hasGlobalPermissions],
    );
    const [remembered] = React.useState(readRememberedUnusedNavEntries);
    React.useEffect(() => {
        const settled = isSeller ? NO_IDS : known;
        if (settled) rememberUnusedNavEntries(settled);
    }, [isSeller, known]);

    if (isSeller) {
        return NO_IDS;
    }
    if (known) {
        return known;
    }
    return isError ? NO_IDS : (remembered ?? SHOP_SIZE_NAV_ENTRY_IDS);
}

/**
 * The entries of the resolved menu that the sidebar shows: without the built-in ones the shop has no
 * use for yet, and with "Store" for the page of the only Store. The command palette and the shortcuts
 * read the resolved menu itself, so a page left out here still opens with them and with its URL.
 */
export function useShopNavMenu(resolved: Array<NavMenuSection | NavMenuItem>) {
    const unusedIds = useUnusedNavEntryIds();
    const hasOnlyStore = useHasOnlyStore();
    return React.useMemo(() => {
        const used = withoutUnusedNavEntries(resolved, unusedIds);
        return hasOnlyStore ? used.map(nameOnlyStore) : used;
    }, [resolved, unusedIds, hasOnlyStore]);
}

/** `/stores` opens the page of the only Store. An extension that puts its own page under the id names it. */
function nameOnlyStore(section: NavMenuSection | NavMenuItem) {
    if (!('items' in section)) {
        return section;
    }
    return {
        ...section,
        items: section.items?.map(item =>
            item.id === BUILT_IN_NAV_ITEM_IDS.Stores && item.url === '/stores' && item.title === 'Stores'
                ? { ...item, title: /* i18n*/ 'Store' }
                : item,
        ),
    };
}
