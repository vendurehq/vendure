import { useRoles } from '@/vdb/hooks/use-roles.js';

import {
    addAssignments,
    removeAssignments,
    RoleAssignmentValue,
    toRoleAssignmentInputs,
} from '../utils/role-assignment-scopes.js';

import { RoleAssignmentsTable } from './role-assignments-table.js';

export interface RoleAssignmentsEditorProps {
    value: RoleAssignmentValue[];
    onChange: (value: RoleAssignmentValue[]) => void;
    /** Set for the User of an API key, which cannot hold the SuperAdmin Role. */
    forApiKey?: boolean;
}

/**
 * Edits the role assignments of a User being created. The form value is the list of
 * `RoleAssignmentInput`s sent with the create mutation. Once the User exists, the assignments
 * are edited through their own mutations instead (see `RolesPageBlock`).
 */
export function RoleAssignmentsEditor({ value, onChange, forApiKey }: Readonly<RoleAssignmentsEditorProps>) {
    const { roles } = useRoles();
    const values = toRoleAssignmentInputs(value);
    const rows = values.map(assignment => ({
        ...assignment,
        role: roles.find(role => role.id === assignment.roleId),
    }));
    return (
        <RoleAssignmentsTable
            assignments={rows}
            canEdit
            startAdding={values.length === 0}
            forApiKey={forApiKey}
            onAdd={added => onChange(addAssignments(values, added))}
            onRemove={removed => onChange(removeAssignments(values, removed))}
        />
    );
}
