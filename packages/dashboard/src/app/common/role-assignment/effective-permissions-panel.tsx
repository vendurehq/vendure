import { MultiSelect } from '@/vdb/components/shared/multi-select.js';
import { RoleScope } from '@/vdb/utils/scope-permissions.js';
import { Trans } from '@lingui/react/macro';

import { RoleAssignmentValue } from './role-assignment-scopes.js';
import { RolePermissionsDisplay } from './role-permissions-display.js';
import { useEffectivePermissions } from './use-effective-permissions.js';

export interface EffectivePermissionsPanelProps {
    assignments: RoleAssignmentValue[];
    /** The scope to show. Without one, the first scope in use. */
    scope?: RoleScope;
    onScopeChange: (scope: RoleScope) => void;
}

/**
 * Shows the permissions a User holds at one scope: the union of the Roles in effect there. A
 * global Role holds at every scope, so it counts in every Store and for every Seller.
 */
export function EffectivePermissionsPanel({
    assignments,
    scope,
    onScopeChange,
}: Readonly<EffectivePermissionsPanelProps>) {
    const { options, selectedScope, roleIds, appliesHere } = useEffectivePermissions(assignments, scope);
    if (!selectedScope) {
        return null;
    }
    return (
        <div className="mt-6 flex flex-col gap-2" data-testid="effective-permissions">
            <div className="flex items-center gap-2">
                <span className="text-sm font-medium">
                    <Trans>Effective permissions at</Trans>
                </span>
                <div className="w-64">
                    <MultiSelect
                        multiple={false}
                        value={options.find(o => o.scope === selectedScope)?.value ?? ''}
                        onChange={value => {
                            const picked = options.find(o => o.value === value);
                            if (picked) {
                                onScopeChange(picked.scope);
                            }
                        }}
                        items={options}
                    />
                </div>
            </div>
            <RolePermissionsDisplay value={roleIds} appliesTo={appliesHere} />
        </div>
    );
}
