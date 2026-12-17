import { useScope } from '@/vdb/hooks/use-scope.js';

import { StorePicker } from './store-picker.js';

/**
 * Picks the Store of the page's scope, such as the Store of a list page in its
 * `LocalScopeProvider`, with "All Stores" for an administrator with a global role assignment.
 */
export function ScopeStorePicker() {
    const { scope, canUseGlobal, setScope } = useScope();
    return (
        <StorePicker
            value={scope?.kind === 'STORE' ? scope.storeId : undefined}
            onChange={storeId => setScope({ kind: 'STORE', storeId })}
            allStores={
                canUseGlobal
                    ? { selected: scope?.kind === 'GLOBAL', onSelect: () => setScope({ kind: 'GLOBAL' }) }
                    : undefined
            }
        />
    );
}
