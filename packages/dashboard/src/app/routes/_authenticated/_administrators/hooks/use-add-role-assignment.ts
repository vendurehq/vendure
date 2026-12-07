import { useChannel } from '@/vdb/hooks/use-channel.js';
import { useGrantableRoles } from '@/vdb/hooks/use-grantable-roles.js';
import { defaultScopeKind } from '@/vdb/utils/role-grants.js';
import { useState } from 'react';

import {
    AssignmentScope,
    GLOBAL_SCOPE,
    RoleAssignmentValue,
    scopeKey,
} from '../utils/role-assignment-scopes.js';

export type ScopeKind = AssignmentScope['kind'];

/**
 * The state of the "add a role" row: the picked Role, the kind of scope and the scopes, and the
 * assignments they make. Picking a Role picks its default scope (see `defaultGrantScopes`) and
 * a kind it can be granted at.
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
    const { refusalAt, scopeKindsFor, defaultScopesFor, nonGrantableRoleIds } = useGrantableRoles({
        forApiKey,
    });
    const [roleId, setRoleIdState] = useState('');
    const [kind, setKindState] = useState<ScopeKind>('STORE');
    const [scopes, setScopes] = useState<AssignmentScope[]>([]);

    const setRoleId = (id: string) => {
        const defaults = id ? defaultScopesFor(id, activeChannel?.id) : [];
        setRoleIdState(id);
        setScopes(defaults);
        setKindState(id ? defaultScopeKind(scopeKindsFor(id), defaults) : 'STORE');
    };

    /** Switches the kind of scope, which clears the picked Stores or Sellers. */
    const setKind = (next: ScopeKind) => {
        setKindState(next);
        setScopes(next === 'GLOBAL' ? [GLOBAL_SCOPE] : []);
    };

    const reset = () => setRoleId('');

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
        kind,
        setKind,
        scopes,
        setScopes,
        reset,
        newAssignments,
        excludeRoleIds: nonGrantableRoleIds,
    };
}
