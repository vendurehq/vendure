import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { PageBlock } from '@/vdb/framework/layout-engine/page-layout.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { RoleScope } from '@/vdb/utils/scope-permissions.js';
import { Trans } from '@lingui/react/macro';
import { useRef, useState } from 'react';
import { UseFormReturn } from 'react-hook-form';

import { EffectivePermissionsPanel } from './effective-permissions-panel.js';
import { RoleAssignmentValue, toRoleAssignmentInputs } from './role-assignment-scopes.js';
import { RoleAssignmentsEditor } from './role-assignments-editor.js';
import { RoleAssignmentRow, RoleAssignmentsTable } from './role-assignments-table.js';
import { useRoleAssignmentMutations } from './use-role-assignment-mutations.js';

export interface RolesPageBlockProps {
    column: 'main' | 'side';
    /**
     * Set on creation: the form whose `roleAssignments` field collects the grants, which are
     * sent with the create mutation.
     */
    createForm?: UseFormReturn<{ roleAssignments: RoleAssignmentValue[] }>;
    /**
     * Set once the User exists: its assignments, which are edited through their own mutations.
     */
    user?: { id: string; roleAssignments: RoleAssignmentRow[] };
    /**
     * Called after an assignment of an existing User was added or removed.
     */
    onChange: () => void;
    /**
     * Set for an API key. See {@link RoleAssignmentsTable}.
     */
    forApiKey?: boolean;
}

/**
 * The Roles block of the Administrator and API key detail pages. On creation it edits the
 * grants as part of the form; once the User exists it lists them and saves each change
 * immediately.
 */
export function RolesPageBlock({
    column,
    createForm,
    user,
    onChange,
    forApiKey,
}: Readonly<RolesPageBlockProps>) {
    const formAssignments = toRoleAssignmentInputs(createForm?.watch('roleAssignments'));
    const { hasPermissions } = usePermissions();
    const mutations = useRoleAssignmentMutations(user?.id, onChange);
    // The assign and remove mutations are guarded by UpdateAdministrator on the server, for
    // API-key Users too
    const canEdit = hasPermissions(['UpdateAdministrator']);
    const [permissionsScope, setPermissionsScope] = useState<RoleScope | undefined>();
    const permissionsRef = useRef<HTMLDivElement>(null);
    // A scope clicked in the assignments table: show what the User can do there
    const showPermissionsAt = (scope: RoleScope) => {
        setPermissionsScope(scope);
        permissionsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    if (createForm) {
        return (
            <PageBlock column={column} blockId="roles" title={<Trans>Roles</Trans>}>
                <FormFieldWrapper
                    control={createForm.control}
                    name="roleAssignments"
                    render={({ field }) => (
                        <RoleAssignmentsEditor
                            value={field.value ?? []}
                            onChange={field.onChange}
                            forApiKey={forApiKey}
                        />
                    )}
                />
                <p className="text-xs text-muted-foreground mt-2">
                    <Trans>Only roles you can grant are shown.</Trans>
                </p>
                <EffectivePermissionsPanel
                    assignments={formAssignments}
                    scope={permissionsScope}
                    onScopeChange={setPermissionsScope}
                />
            </PageBlock>
        );
    }
    if (!user) {
        return null;
    }
    return (
        <PageBlock column={column} blockId="roles" title={<Trans>Roles</Trans>}>
            <RoleAssignmentsTable
                assignments={user.roleAssignments}
                canEdit={canEdit}
                forApiKey={forApiKey}
                busy={mutations.isPending}
                onAdd={mutations.assign}
                onRemove={mutations.remove}
                onScopeSelect={showPermissionsAt}
            />
            <p className="text-xs text-muted-foreground mt-2">
                <Trans>Changes save immediately.</Trans>
            </p>
            <div ref={permissionsRef} className="scroll-mt-4">
                <EffectivePermissionsPanel
                    assignments={user.roleAssignments}
                    scope={permissionsScope}
                    onScopeChange={setPermissionsScope}
                />
            </div>
        </PageBlock>
    );
}
