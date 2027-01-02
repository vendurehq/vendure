import {
    ScopeContext,
    type ScopeContextValue,
    type ScopeMarket,
    type ScopeSeller,
    type ScopeStore,
} from '@/vdb/providers/scope-provider.js';
import type { DashboardScope, DashboardScopeKind, ScopeCoverage } from '@/vdb/utils/scope.js';
import * as React from 'react';

export type {
    DashboardScope,
    DashboardScopeKind,
    ScopeContextValue,
    ScopeCoverage,
    ScopeMarket,
    ScopeSeller,
    ScopeStore,
};

/**
 * @description
 * Provides the active scope of the Dashboard and the means to change it: see
 * {@link ScopeContextValue}. The scope is global, a Store, or a Seller (in a Store or not), with a
 * Market of the Store. The Dashboard sends it with every Admin API request as the Store, Seller and
 * Market headers.
 *
 * An administrator whose global role assignments grant everything they may do always works in the
 * global scope, and `setScope()` changes it only on a page with a scope of its own. See
 * {@link LocalScopeProvider}.
 *
 * @example
 * ```tsx
 * const { scope, store, market, setScope } = useScope();
 *
 * const currencyCode = market?.currencyCode;
 * // On a page with a scope of its own
 * setScope({ kind: 'STORE', storeId: '2' });
 * ```
 *
 * @docsCategory hooks
 * @docsPage useScope
 * @docsWeight 0
 * @since 4.0.0
 */
export function useScope() {
    const context = React.useContext(ScopeContext);
    if (context === undefined) {
        throw new Error('useScope must be used within a ScopeProvider');
    }
    return context;
}
