import { DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import type { ScopeSeller, ScopeStore } from '@/vdb/providers/scope-provider.js';
import { DashboardScope, getScopeKey } from '@/vdb/utils/scope.js';
import { useLingui } from '@lingui/react/macro';
import { useCallback, useMemo } from 'react';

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
 * The data and actions of the scope switcher, without rendering: "All Stores" for an
 * administrator with a global role assignment, the Stores and the Sellers they cover in two paged
 * groups, one search term for both, and the label of the active scope. `isHidden` is true when the
 * administrator reaches one scope only, so there is nothing to switch to.
 *
 * @docsCategory hooks
 * @docsPage useScopeSwitcher
 * @since 4.0.0
 */
export function useScopeSwitcher() {
    const { t } = useLingui();
    const { scope, store, seller, canUseGlobal, coverage, setScope, stores, sellers } = useScope();
    const activeKey = getScopeKey(
        scope && { kind: scope.kind, storeId: scope.storeId, sellerId: scope.sellerId },
    );

    const storeLabel = useCallback(
        (s: Pick<ScopeStore, 'code'>) => (s.code === DEFAULT_CHANNEL_CODE ? t`Default channel` : s.code),
        [t],
    );

    const toOption = useCallback(
        (optionScope: DashboardScope, label: string, storeId?: string): ScopeSwitcherOption => {
            const key = getScopeKey(optionScope);
            return { key, scope: optionScope, label, storeId, isActive: key === activeKey };
        },
        [activeKey],
    );

    const allStores = useMemo(
        () => (canUseGlobal ? toOption({ kind: 'GLOBAL' }, t`All Stores`) : undefined),
        [canUseGlobal, toOption, t],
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

    const reachableScopes =
        (coverage.global ? Infinity : 0) + coverage.storeIds.length + coverage.sellerIds.length;
    const isHidden = reachableScopes <= 1;

    let activeLabel = '';
    if (scope?.kind === 'GLOBAL') {
        activeLabel = t`All Stores`;
    } else if (scope?.kind === 'STORE') {
        activeLabel = store ? storeLabel(store) : (scope.storeId ?? '');
    } else if (scope?.kind === 'SELLER') {
        activeLabel = seller?.name ?? scope.sellerId ?? '';
    }

    const { setSearchTerm: setStoreSearch } = stores;
    const { setSearchTerm: setSellerSearch } = sellers;
    const setSearchTerm = useCallback(
        (term: string) => {
            setStoreSearch(term);
            setSellerSearch(term);
        },
        [setStoreSearch, setSellerSearch],
    );

    const select = useCallback((option: ScopeSwitcherOption) => setScope(option.scope), [setScope]);

    return {
        isHidden,
        activeLabel,
        activeStoreId: scope?.storeId,
        allStores,
        stores: storeGroup,
        sellers: sellerGroup,
        searchTerm: stores.searchTerm,
        setSearchTerm,
        select,
    };
}
