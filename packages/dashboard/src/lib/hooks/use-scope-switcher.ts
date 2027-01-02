import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useScopeSellerList, useScopeStoreList } from '@/vdb/hooks/use-scope-lists.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import type { ScopeSeller, ScopeStore } from '@/vdb/providers/scope-provider.js';
import { canSwitchScope, DashboardScope, getScopeKey } from '@/vdb/utils/scope.js';
import { useLingui } from '@lingui/react/macro';
import { useDebounce } from '@uidotdev/usehooks';
import { useCallback, useMemo, useState } from 'react';

/** How long the search waits after the last keystroke before it queries the server. */
const SEARCH_DEBOUNCE_MS = 250;

/**
 * The key an option is compared by to tell the active one: a Seller by its id only, so that a
 * Seller in a Store is shown as its Seller, and a Store without its Market.
 */
function getOptionKey(scope: DashboardScope | undefined): string {
    if (scope?.kind === 'SELLER') {
        return getScopeKey({ kind: 'SELLER', sellerId: scope.sellerId });
    }
    return getScopeKey(scope && { kind: scope.kind, storeId: scope.storeId });
}

/**
 * @description
 * A scope the scope switcher offers.
 *
 * @docsCategory hooks
 * @docsPage useScopeSwitcher
 * @since 4.0.0
 */
export interface ScopeSwitcherOption {
    key: string;
    scope: DashboardScope;
    label: string;
    /** The Store id, for the Store's colour. */
    storeId?: string;
    isActive: boolean;
}

/**
 * @description
 * A group of the scope switcher, which loads one page at a time.
 *
 * @docsCategory hooks
 * @docsPage useScopeSwitcher
 * @since 4.0.0
 */
export interface ScopeSwitcherGroup {
    options: ScopeSwitcherOption[];
    totalItems: number;
    hasNextPage: boolean;
    loadMore: () => void;
    isLoading: boolean;
}

/**
 * @description
 * The data and actions of the scope switcher, without rendering: the Stores and the Sellers the
 * administrator covers in two paged groups, one search term for both, and the label of the active
 * scope. `isHidden` is true when there is nothing to switch to: for an administrator whose global
 * role assignments grant everything they may do, who always works in all Stores, and for one who
 * reaches a single Store or Seller. `allStores` is the option for all Stores, for an administrator
 * with a global role assignment who may do more in some Store or for some Seller.
 *
 * The groups are lists of their own, so a search doesn't filter the scope state's lists. The
 * search is sent to the server once the term has not changed for 250ms.
 *
 * @docsCategory hooks
 * @docsPage useScopeSwitcher
 * @since 4.0.0
 */
export function useScopeSwitcher() {
    const { t } = useLingui();
    const { scope, store, seller, coverage, setScope } = useScope();
    const { isAuthenticated } = useAuth();
    const activeKey = getOptionKey(scope);
    const [searchTerm, setSearchTerm] = useState('');
    const debouncedTerm = useDebounce(searchTerm, SEARCH_DEBOUNCE_MS);
    const storeCodeLabel = useStoreCodeLabel();
    const stores = useScopeStoreList(isAuthenticated, debouncedTerm);
    const sellers = useScopeSellerList(isAuthenticated, coverage, debouncedTerm);

    const storeLabel = useCallback((s: Pick<ScopeStore, 'code'>) => storeCodeLabel(s.code), [storeCodeLabel]);

    const toOption = useCallback(
        (optionScope: DashboardScope, label: string, storeId?: string): ScopeSwitcherOption => {
            const key = getScopeKey(optionScope);
            return {
                key,
                scope: optionScope,
                label,
                storeId,
                isActive: getOptionKey(optionScope) === activeKey,
            };
        },
        [activeKey],
    );

    const allStores = useMemo(
        () => (coverage.global ? toOption({ kind: 'GLOBAL' }, t`All Stores`) : undefined),
        [coverage.global, toOption, t],
    );

    const storeGroup = useMemo<ScopeSwitcherGroup>(
        () => ({
            options: stores.items.map(s => toOption({ kind: 'STORE', storeId: s.id }, storeLabel(s), s.id)),
            totalItems: stores.totalItems,
            hasNextPage: stores.hasNextPage,
            loadMore: stores.fetchNextPage,
            isLoading: stores.isLoading,
        }),
        [stores, toOption, storeLabel],
    );

    const sellerGroup = useMemo<ScopeSwitcherGroup>(
        () => ({
            options: sellers.items.map((s: ScopeSeller) =>
                toOption({ kind: 'SELLER', sellerId: s.id }, s.name),
            ),
            totalItems: sellers.totalItems,
            hasNextPage: sellers.hasNextPage,
            loadMore: sellers.fetchNextPage,
            isLoading: sellers.isLoading,
        }),
        [sellers, toOption],
    );

    const isHidden = !canSwitchScope(coverage);

    let activeLabel = '';
    if (scope?.kind === 'GLOBAL') {
        activeLabel = t`All Stores`;
    } else if (scope?.kind === 'STORE') {
        activeLabel = store ? storeLabel(store) : (scope.storeId ?? '');
    } else if (scope?.kind === 'SELLER') {
        activeLabel = seller?.name ?? scope.sellerId ?? '';
    }

    const select = useCallback(
        (option: ScopeSwitcherOption) => {
            // Picking the active scope again would drop its Market
            if (!option.isActive) {
                setScope(option.scope);
            }
        },
        [setScope],
    );

    return {
        isHidden,
        activeLabel,
        activeStoreId: scope?.storeId,
        allStores,
        stores: storeGroup,
        sellers: sellerGroup,
        searchTerm,
        setSearchTerm,
        select,
    };
}
