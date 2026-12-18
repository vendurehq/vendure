import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { useMemo } from 'react';

import { StoreLabel } from '../page-store-label.js';

/**
 * Names the Store a settings page works in when the administrator doesn't pick it on the page, as
 * for an administrator of several Stores who comes from the page of one: see
 * `resolveSettingsStore`.
 */
export function SettingsStoreLabel({
    storeId,
    withHeading = false,
}: Readonly<{
    storeId: string;
    /** Puts "Store" before the Store's name, where no block title names it, as in an action bar. */
    withHeading?: boolean;
}>) {
    const scopes = useMemo(() => [{ kind: 'STORE' as const, storeId }], [storeId]);
    const { labelFor } = useScopeLabels(scopes);
    const name = labelFor(scopes[0]);
    if (withHeading) {
        return <StoreLabel name={name} data-testid="settings-store-label" />;
    }
    return (
        <span className="text-sm" data-testid="settings-store-label">
            {name}
        </span>
    );
}
