import { PermissionScopeKind, PermissionScopesByName } from '@/vdb/utils/permissions-in-store.js';
import { useMemo } from 'react';

import { useServerConfig } from './use-server-config.js';

/**
 * @description
 * The kinds of scope (global, Store, Seller) at which each permission applies, by permission
 * name, as the server config describes them.
 *
 * @docsCategory hooks
 * @docsPage usePermissionScopesByName
 * @since 4.0.0
 */
export function usePermissionScopesByName(): PermissionScopesByName {
    const serverPermissions = useServerConfig()?.permissions;
    return useMemo(
        () =>
            new Map((serverPermissions ?? []).map(p => [p.name, p.scopes as readonly PermissionScopeKind[]])),
        [serverPermissions],
    );
}
