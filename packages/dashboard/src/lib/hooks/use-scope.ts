import { ScopeContext } from '@/vdb/providers/scope-provider.js';
import * as React from 'react';

/**
 * @description
 * Provides the active scope of the Dashboard and the means to change it: see
 * {@link ScopeContextValue}. The scope is global, a Store, or a Seller (in a Store or not), with a
 * Market of the Store. The Dashboard sends it with every Admin API request as the Store, Seller and
 * Market headers. Replaces {@link useChannel}.
 *
 * @example
 * ```tsx
 * const { scope, store, market, setScope } = useScope();
 *
 * const currencyCode = market?.currencyCode;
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
