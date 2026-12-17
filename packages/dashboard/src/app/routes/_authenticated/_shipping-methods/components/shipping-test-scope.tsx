import { MarketPicker } from '@/vdb/components/layout/market-picker.js';
import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { DashboardScope, getScopeKey } from '@/vdb/utils/scope.js';
import { ReactNode, useState } from 'react';

import { StorePicker } from '../../../../common/settings-store/store-picker.js';

/**
 * The Store and Market a shipping method test starts in: the given Store, such as the Store that
 * owns the method, else the Store the page works in with its Market, else the first Store.
 */
export function getDefaultShippingTestScope(input: {
    defaultStoreId: string | undefined;
    scope: DashboardScope | undefined;
    firstStoreId: string | undefined;
}): DashboardScope | undefined {
    const { defaultStoreId, scope, firstStoreId } = input;
    const scopeStoreId = scope?.kind === 'STORE' ? scope.storeId : undefined;
    if (defaultStoreId && defaultStoreId !== scopeStoreId) {
        return { kind: 'STORE', storeId: defaultStoreId };
    }
    if (scopeStoreId) {
        return { kind: 'STORE', storeId: scopeStoreId, marketCode: scope?.marketCode };
    }
    return firstStoreId ? { kind: 'STORE', storeId: firstStoreId } : undefined;
}

/**
 * Runs a shipping method test in a Store and Market of its own. The test order's prices and taxes,
 * and the shipping methods it is eligible for, come from them. An administrator of several Stores
 * picks the Store, and a Store with several Markets gets a Market picker.
 * A change of Store or Market starts the test anew.
 */
export function ShippingTestScope({
    defaultStoreId,
    children,
}: Readonly<{
    /** The Store to start in, such as the Store that owns the shipping method under test. */
    defaultStoreId?: string;
    children: ReactNode;
}>) {
    const { scope, stores, coverage } = useScope();
    const [picked, setPicked] = useState<DashboardScope>();
    const testScope =
        picked ?? getDefaultShippingTestScope({ defaultStoreId, scope, firstStoreId: stores.items[0]?.id });
    // An administrator of one Store has nothing to pick
    const canPickStore = coverage.global || coverage.storeIds.length > 1;
    return (
        <LocalScopeProvider scope={testScope} onScopeChange={setPicked}>
            <div className="flex flex-wrap items-center gap-2 px-4" data-testid="shipping-test-scope">
                {canPickStore && (
                    <StorePicker
                        value={testScope?.storeId}
                        onChange={storeId => setPicked({ kind: 'STORE', storeId })}
                    />
                )}
                <div className="w-48">
                    <MarketPicker />
                </div>
            </div>
            <div key={getScopeKey(testScope)}>{children}</div>
        </LocalScopeProvider>
    );
}
