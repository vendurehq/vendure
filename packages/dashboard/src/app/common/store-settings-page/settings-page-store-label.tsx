import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { useMemo } from 'react';

/** The name of the Store of a Market or SalesChannel, as text. */
export function SettingsPageStoreLabel({ storeId }: Readonly<{ storeId: string }>) {
    const scopes = useMemo(() => [{ kind: 'STORE' as const, storeId }], [storeId]);
    const { labelFor } = useScopeLabels(scopes);
    return (
        <span className="text-sm" data-testid="settings-page-store-label">
            {labelFor(scopes[0])}
        </span>
    );
}
