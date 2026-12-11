import { useGrantableRoles } from '@/vdb/hooks/use-grantable-roles.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { defaultScopeKind, toRoleScope } from '@/vdb/utils/role-grants.js';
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
    const { scope: activeScope } = useScope();
    const { refusalAt, scopeKindsFor, defaultScopesFor, nonGrantableRoleIds } = useGrantableRoles({
        forApiKey,
    });
    const [roleId, setRoleIdState] = useState('');
    const [kind, setKindState] = useState<ScopeKind>('STORE');
    const [scopes, setScopes] = useState<AssignmentScope[]>([]);

    const setRoleId = (id: string) => {
        const defaults = id ? defaultScopesFor(id, toRoleScope(activeScope)) : [];
        const nextKind = id ? defaultScopeKind(scopeKindsFor(id), defaults) : 'STORE';
        setRoleIdState(id);
        // The global kind has one scope, so starting on it picks it, as switching to it does
        setScopes(nextKind === 'GLOBAL' ? [GLOBAL_SCOPE] : defaults);
        setKindState(nextKind);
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
