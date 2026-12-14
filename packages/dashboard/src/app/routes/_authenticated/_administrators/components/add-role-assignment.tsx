import { RoleSelector } from '@/vdb/components/shared/role-selector.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Trans } from '@lingui/react/macro';
import { Plus } from 'lucide-react';

import { useAddRoleAssignment } from '../hooks/use-add-role-assignment.js';
import { RoleAssignmentValue } from '../utils/role-assignment-scopes.js';

import { ScopePicker } from './scope-picker.js';

export interface AddRoleAssignmentProps {
    /** The assignments the User already has. */
    existing: readonly RoleAssignmentValue[];
    forApiKey?: boolean;
    busy?: boolean;
    /** Called with the new assignments. A returned promise keeps the row open until it settles. */
    onAdd: (assignments: RoleAssignmentValue[]) => unknown;
    onCancel?: () => void;
}

/**
 * The row that grants a Role: a Role picker, a scope picker and an "Assign role" button.
 */
export function AddRoleAssignment({
    existing,
    forApiKey,
    busy,
    onAdd,
    onCancel,
}: Readonly<AddRoleAssignmentProps>) {
    const { roleId, setRoleId, kind, setKind, scopes, setScopes, reset, newAssignments, excludeRoleIds } =
        useAddRoleAssignment({ existing, forApiKey });
    const add = async () => {
        try {
            await onAdd(newAssignments);
            reset();
        } catch {
            // The caller reports the error; the row keeps the picks so they can be retried
        }
    };
    return (
        <div className="flex items-start gap-2" data-testid="add-role-assignment">
            <div className="flex-1">
                <RoleSelector
                    multiple={false}
                    value={roleId}
                    onChange={setRoleId}
                    excludeIds={excludeRoleIds}
                />
            </div>
            <div className="flex-[2]">
                <ScopePicker
                    roleId={roleId || undefined}
                    kind={kind}
                    onKindChange={setKind}
                    value={scopes}
                    onChange={setScopes}
                    forApiKey={forApiKey}
                />
            </div>
            <Button
                type="button"
                variant="outline"
                disabled={newAssignments.length === 0 || busy}
                onClick={add}
            >
                <Plus className="h-4 w-4" />
                <Trans>Assign role</Trans>
            </Button>
            {onCancel && (
                <Button type="button" variant="ghost" onClick={onCancel}>
                    <Trans>Cancel</Trans>
                </Button>
            )}
        </div>
    );
}
