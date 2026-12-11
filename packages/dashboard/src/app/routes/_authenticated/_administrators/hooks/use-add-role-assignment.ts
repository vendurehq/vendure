import { useGrantableRoles } from '@/vdb/hooks/use-grantable-roles.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { toRoleScope } from '@/vdb/utils/role-grants.js';
import { useState } from 'react';

import {
    AssignmentScope,
    GLOBAL_SCOPE,
    initialAssignmentScopes,
    RoleAssignmentValue,
    scopeKey,
} from '../utils/role-assignment-scopes.js';

export type ScopeKind = AssignmentScope['kind'];

/**
 * The state of the "add a role" row: the picked Role, the kind of scope and the scopes, and the
 * assignments they make. Picking a Role starts on its default scope (see `defaultGrantScopes`),
 * otherwise on the first kind it can be granted at. Starting on the global kind picks the global
 * scope (see `initialAssignmentScopes`).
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
        const initial = id
            ? initialAssignmentScopes(scopeKindsFor(id), defaultScopesFor(id, toRoleScope(activeScope)))
            : { kind: 'STORE' as const, scopes: [] };
        setRoleIdState(id);
        setScopes(initial.scopes);
        setKindState(initial.kind);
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
