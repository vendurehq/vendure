import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { Trans } from '@lingui/react/macro';
import { useMemo } from 'react';

/**
 * Names the Store a settings page works in when the administrator doesn't pick it on the page, as
 * for an administrator of several Stores who comes from the page of one: see
 * `resolveSettingsStore`.
 */
export function SettingsStoreLabel({ storeId }: Readonly<{ storeId: string }>) {
    const scopes = useMemo(() => [{ kind: 'STORE' as const, storeId }], [storeId]);
    const { labelFor } = useScopeLabels(scopes);
    return (
        <span className="flex items-center gap-2 text-sm" data-testid="settings-store-label">
            <span className="text-muted-foreground">
                <Trans>Store</Trans>
            </span>
            <span>{labelFor(scopes[0])}</span>
        </span>
    );
}
