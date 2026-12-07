import { useRoles } from '@/vdb/hooks/use-roles.js';
import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { useMemo } from 'react';

import {
    AssignmentScope,
    RoleAssignmentValue,
    roleIdsInEffectAt,
    scopeKey,
    scopesInUse,
} from '../utils/role-assignment-scopes.js';

/**
 * The scopes at which a User's effective permissions can be shown, and the Roles in effect at
 * the picked one (the global Roles and those assigned there). A scope where some Role in effect
 * is hidden from the active user would show an incomplete list, so it is not offered.
 */
export function useEffectivePermissions(
    assignments: readonly RoleAssignmentValue[],
    pickedScope: AssignmentScope | undefined,
) {
    const { roles } = useRoles();
    const scopes = useMemo(() => {
        const readable = new Set(roles.map(role => role.id));
        return scopesInUse(assignments).filter(scope =>
            roleIdsInEffectAt(assignments, scope).every(roleId => readable.has(roleId)),
        );
    }, [assignments, roles]);
    const { labelFor } = useScopeLabels(scopes);
    const pickedKey = pickedScope ? scopeKey(pickedScope) : undefined;
    const selectedScope = scopes.find(scope => scopeKey(scope) === pickedKey) ?? scopes[0];
    return {
        options: scopes.map(scope => ({ value: scopeKey(scope), label: labelFor(scope), scope })),
        selectedScope,
        roleIds: selectedScope ? roleIdsInEffectAt(assignments, selectedScope) : [],
    };
}
