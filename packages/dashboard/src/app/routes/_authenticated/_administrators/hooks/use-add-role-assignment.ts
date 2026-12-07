import { useChannel } from '@/vdb/hooks/use-channel.js';
import { useGrantableRoles } from '@/vdb/hooks/use-grantable-roles.js';
import { useRoles } from '@/vdb/hooks/use-roles.js';
import { isSuperAdminRole } from '@/vdb/utils/is-super-admin-role.js';
import { useCallback, useState } from 'react';

import {
    AssignmentScope,
    GLOBAL_SCOPE,
    RoleAssignmentValue,
    scopeKey,
    sellerScope,
    storeScope,
} from '../utils/role-assignment-scopes.js';

/**
 * The state of the "add a role" row: the picked Role and scopes, and the assignments they make.
 * Picking a Role picks its default scope: the owner of a Store- or Seller-owned Role, all Stores
 * for the SuperAdmin Role, and otherwise the active Store when the Role can be granted there.
 */
export function useAddRoleAssignment({
    existing,
    forApiKey,
}: {
    /** The assignments the User already has, which are not added again. */
    existing: readonly RoleAssignmentValue[];
    forApiKey?: boolean;
}) {
    // TODO(v4-channels P10-5): default to the active scope from useScope once the Dashboard keeps the active Store and Seller.
    const { activeChannel } = useChannel();
    const { roles } = useRoles();
    const { refusalAt, nonGrantableRoleIds } = useGrantableRoles({ forApiKey });
    const [roleId, setRoleIdState] = useState('');
    const [scopes, setScopes] = useState<AssignmentScope[]>([]);

    const defaultScopesFor = useCallback(
        (id: string): AssignmentScope[] => {
            const role = roles.find(r => r.id === id);
            if (!role) {
                return [];
            }
            const owner = role.owner;
            const candidates: AssignmentScope[] = isSuperAdminRole(role)
                ? [GLOBAL_SCOPE]
                : owner?.kind === 'STORE' && owner.storeId
                  ? [storeScope(owner.storeId)]
                  : owner?.kind === 'SELLER' && owner.sellerId
                    ? [sellerScope(owner.sellerId)]
                    : activeChannel
                      ? [storeScope(activeChannel.id)]
                      : [];
            return candidates.filter(scope => !refusalAt(id, scope));
        },
        [roles, activeChannel, refusalAt],
    );

    const setRoleId = (id: string) => {
        setRoleIdState(id);
        setScopes(defaultScopesFor(id));
    };

    const reset = () => {
        setRoleIdState('');
        setScopes([]);
    };

    const existingKeys = new Set(existing.map(a => `${a.roleId}|${scopeKey(a.scope)}`));
    const newAssignments: RoleAssignmentValue[] = roleId
        ? scopes
              .filter(scope => !refusalAt(roleId, scope))
              .filter(scope => !existingKeys.has(`${roleId}|${scopeKey(scope)}`))
              .map(scope => ({ roleId, scope }))
        : [];

    return {
        roleId,
        setRoleId,
        scopes,
        setScopes,
        reset,
        newAssignments,
        excludeRoleIds: nonGrantableRoleIds,
    };
}
