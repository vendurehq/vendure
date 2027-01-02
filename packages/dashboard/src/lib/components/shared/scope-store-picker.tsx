import { useScope } from '@/vdb/hooks/use-scope.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { canPickScopeStore } from '@/vdb/utils/scope.js';
import type { ReactNode } from 'react';

import { StoreSelector } from './store-selector.js';

/**
 * @description
 * Props for {@link ScopeStorePicker}.
 *
 * @docsCategory components
 * @docsPage ScopeStorePicker
 * @since 4.0.0
 */
export interface ScopeStorePickerProps {
    /** What the picker names the picked Store, such as "Sold in" on a list of products. Defaults to "Store". */
    label?: ReactNode;
    /**
     * `false` shows no choice, for a page which must not start in all Stores: the administrator has to
     * pick a Store or "All Stores" first, such as before they give access to them.
     *
     * @default true
     */
    isPicked?: boolean;
}

/**
 * @description
 * Picks the Store which a page of an extension works in, with "All Stores" for an administrator
 * with a global role assignment. The Dashboard has no such switch of its own, so a page which needs a
 * Store shows this one. Use it on a page with a {@link LocalScopeProvider} which has an
 * `onScopeChange`. It renders nothing when there is no Store to pick: in an installation with one
 * Store, for an administrator of one Store, and for a Seller.
 *
 * @example
 * ```tsx
 * <LocalScopeProvider scope={scope} onScopeChange={setScope}>
 *     <Page pageId="reviews">
 *         <PageActionBar>
 *             <ActionBarItem itemId="store-picker">
 *                 <ScopeStorePicker />
 *             </ActionBarItem>
 *         </PageActionBar>
 *     </Page>
 * </LocalScopeProvider>
 * ```
 *
 * @docsCategory components
 * @docsPage ScopeStorePicker
 * @docsWeight 0
 * @since 4.0.0
 */
export function ScopeStorePicker({ label, isPicked = true }: Readonly<ScopeStorePickerProps>) {
    const { scope, coverage, canUseGlobal, isScopeFixed, setScope } = useScope();
    const severalStores = useStoreCount() > 1;
    if (isScopeFixed || !severalStores || !canPickScopeStore(scope, coverage)) {
        return null;
    }
    return (
        <StoreSelector
            value={isPicked && scope?.kind === 'STORE' ? scope.storeId : undefined}
            onChange={storeId => setScope({ kind: 'STORE', storeId })}
            label={label}
            allStores={
                canUseGlobal
                    ? {
                          selected: isPicked && scope?.kind === 'GLOBAL',
                          onSelect: () => setScope({ kind: 'GLOBAL' }),
                      }
                    : undefined
            }
        />
    );
}
