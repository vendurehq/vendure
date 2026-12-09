import { Button } from '@/vdb/components/ui/button.js';
import { Chip, type ChipRemoveProps } from '@/vdb/components/ui/chip.js';
import { ConfirmDialog } from '@/vdb/components/ui/confirm-dialog.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/vdb/components/ui/tooltip.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';

import {
    AssignmentScope,
    filterAssignmentGroups,
    groupAssignmentsByRole,
    RoleAssignmentGroup,
    RoleAssignmentValue,
    scopeKey,
} from '../utils/role-assignment-scopes.js';
import { AddRoleAssignment } from './add-role-assignment.js';

export interface RoleAssignmentRow extends RoleAssignmentValue {
    role?: { code: string; description?: string | null; permissions: readonly string[] } | null;
}

export interface RoleAssignmentsTableProps {
    /**
     * The User's assignments. For an existing User these are `User.roleAssignments`, which the
     * server has already filtered to the ones the active user may grant or remove.
     */
    assignments: RoleAssignmentRow[];
    /** Shows the remove buttons and the "Add role" row. */
    canEdit: boolean;
    /**
     * Set for the User of an API key. The server refuses grants of the SuperAdmin Role to an API
     * key, so it is not offered. A key may hold a Role at any scope.
     */
    forApiKey?: boolean;
    /** A change is in flight. */
    busy?: boolean;
    /** Shows the "Add role" row from the start, as on a new User. */
    startAdding?: boolean;
    /** Called with new assignments. A returned promise keeps the add row open until it settles. */
    onAdd: (assignments: RoleAssignmentValue[]) => unknown;
    onRemove: (assignments: RoleAssignmentValue[]) => void;
    /** Called when a scope chip is clicked, to show the permissions held there. */
    onScopeSelect?: (scope: AssignmentScope) => void;
}

/**
 * The number of scope chips a Role row shows before collapsing the rest behind "+N more".
 */
const VISIBLE_SCOPES = 12;
/**
 * From this many assignments on, the table gets a filter input.
 */
const FILTER_THRESHOLD = 10;

type Group = RoleAssignmentGroup<RoleAssignmentRow>;

/**
 * Lists a User's role assignments as one row per Role, with the scopes it is held at as
 * removable chips: "All Stores" for a global assignment, a Store's code, or a Seller's name. A
 * global assignment is one chip, never one per Store. "Add role" opens a row with a Role picker
 * and a scope picker.
 *
 * Placeholder UI: the component takes the assignments and reports changes. The create form and
 * the mutations of an existing User are wired by `RolesPageBlock`.
 */
export function RoleAssignmentsTable({
    assignments,
    canEdit,
    forApiKey,
    busy,
    startAdding,
    onAdd,
    onRemove,
    onScopeSelect,
}: Readonly<RoleAssignmentsTableProps>) {
    const { t } = useLingui();
    const { permissionsLoaded } = usePermissions();
    // Until the permissions load, the edit controls keep their place, disabled, so the
    // table does not grow when they appear. They go only if editing is not allowed.
    const editShown = canEdit || !permissionsLoaded;
    const scopes = useMemo(() => assignments.map(a => a.scope), [assignments]);
    const { labelFor } = useScopeLabels(scopes);
    const [filter, setFilter] = useState('');
    const [expandedRoleIds, setExpandedRoleIds] = useState<Set<string>>(new Set());
    const [groupToRemove, setGroupToRemove] = useState<Group | undefined>();
    // The add row stays behind an "Add role" button, so that viewing a User's roles shows only
    // the roles
    const [adding, setAdding] = useState(!!startAdding);

    const roleLabel = (group: Group) => {
        const role = group.assignments[0]?.role;
        return role?.description || role?.code || group.roleId;
    };
    const groups = groupAssignmentsByRole(assignments);
    const showFilter = assignments.length > FILTER_THRESHOLD;
    const term = showFilter ? filter.trim() : '';
    const visibleGroups = filterAssignmentGroups(groups, term, roleLabel, labelFor);

    const toggleExpanded = (roleId: string) =>
        setExpandedRoleIds(current => {
            const next = new Set(current);
            if (next.has(roleId)) {
                next.delete(roleId);
            } else {
                next.add(roleId);
            }
            return next;
        });
    const toValues = (group: Group): RoleAssignmentValue[] =>
        group.assignments.map(({ roleId, scope }) => ({ roleId, scope }));

    return (
        <div className="flex flex-col gap-4">
            {showFilter && (
                <Input
                    value={filter}
                    onChange={event => setFilter(event.target.value)}
                    placeholder={t`Filter...`}
                    aria-label={t`Filter role assignments`}
                    className="max-w-sm"
                />
            )}
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead className="w-1/3">
                            <Trans>Role</Trans>
                        </TableHead>
                        <TableHead>
                            <Trans>Scopes</Trans>
                        </TableHead>
                        {editShown && <TableHead className="w-12" />}
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {visibleGroups.length === 0 && (
                        <TableRow>
                            <TableCell colSpan={editShown ? 3 : 2} className="text-muted-foreground">
                                {groups.length === 0 ? (
                                    <Trans>No roles assigned</Trans>
                                ) : (
                                    <Trans>No matches</Trans>
                                )}
                            </TableCell>
                        </TableRow>
                    )}
                    {visibleGroups.map(({ group: fullGroup, shown: matching }) => {
                        // The filter narrows the chips shown, never what the row's button removes
                        // or the count it reports: those cover every scope of the Role
                        const group = { ...fullGroup, assignments: matching };
                        const shownCount = group.assignments.length;
                        const totalCount = fullGroup.assignments.length;
                        const expanded = expandedRoleIds.has(group.roleId) || term !== '';
                        const shown = expanded
                            ? group.assignments
                            : group.assignments.slice(0, VISIBLE_SCOPES);
                        const hiddenCount = group.assignments.length - shown.length;
                        return (
                            <TableRow key={group.roleId} data-testid="role-assignment-row">
                                <TableCell className="align-top">
                                    <div className="font-medium">{roleLabel(group)}</div>
                                    {totalCount > 1 && (
                                        <div className="text-xs text-muted-foreground">
                                            {shownCount < totalCount ? (
                                                <Trans>
                                                    {shownCount} of {totalCount} scopes
                                                </Trans>
                                            ) : (
                                                <Trans>{totalCount} scopes</Trans>
                                            )}
                                        </div>
                                    )}
                                </TableCell>
                                <TableCell>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        {shown.map(assignment => {
                                            const label = labelFor(assignment.scope);
                                            const removeProps: ChipRemoveProps = editShown
                                                ? {
                                                      onRemove: () =>
                                                          onRemove([
                                                              {
                                                                  roleId: group.roleId,
                                                                  scope: assignment.scope,
                                                              },
                                                          ]),
                                                      removeLabel: t`Remove ${roleLabel(group)} at ${label}`,
                                                  }
                                                : {};
                                            return (
                                                <Chip
                                                    key={scopeKey(assignment.scope)}
                                                    variant="default"
                                                    data-testid="role-assignment-scope"
                                                    {...removeProps}
                                                    disabled={busy || !canEdit}
                                                >
                                                    {onScopeSelect ? (
                                                        <Tooltip>
                                                            <TooltipTrigger
                                                                render={
                                                                    <button
                                                                        type="button"
                                                                        className="hover:underline"
                                                                        onClick={() =>
                                                                            onScopeSelect(assignment.scope)
                                                                        }
                                                                    />
                                                                }
                                                            >
                                                                {label}
                                                            </TooltipTrigger>
                                                            <TooltipContent>
                                                                <Trans>Show permissions</Trans>
                                                            </TooltipContent>
                                                        </Tooltip>
                                                    ) : (
                                                        label
                                                    )}
                                                </Chip>
                                            );
                                        })}
                                        {(hiddenCount > 0 ||
                                            (expandedRoleIds.has(group.roleId) &&
                                                group.assignments.length > VISIBLE_SCOPES &&
                                                term === '')) && (
                                            <Button
                                                type="button"
                                                variant="link"
                                                size="sm"
                                                // eslint-disable-next-line button-repaint/no-restricted-syntax -- an inline text link: no Button size has the line height
                                                className="h-auto px-1"
                                                onClick={() => toggleExpanded(group.roleId)}
                                            >
                                                {hiddenCount > 0 ? (
                                                    <Trans>+{hiddenCount} more</Trans>
                                                ) : (
                                                    <Trans>Show fewer</Trans>
                                                )}
                                            </Button>
                                        )}
                                    </div>
                                </TableCell>
                                {editShown && (
                                    <TableCell className="align-top">
                                        <RemoveRoleButton
                                            scopeCount={totalCount}
                                            disabled={busy || !canEdit}
                                            onRemove={() => onRemove(toValues(fullGroup))}
                                            onConfirmRemove={() => setGroupToRemove(fullGroup)}
                                        />
                                    </TableCell>
                                )}
                            </TableRow>
                        );
                    })}
                </TableBody>
            </Table>
            {editShown && !adding && (
                <div>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setAdding(true)}
                        disabled={!canEdit}
                    >
                        <Plus className="h-4 w-4" />
                        <Trans>Add role</Trans>
                    </Button>
                </div>
            )}
            {canEdit && adding && (
                <AddRoleAssignment
                    existing={assignments}
                    forApiKey={forApiKey}
                    busy={busy}
                    onAdd={async values => {
                        await onAdd(values);
                        setAdding(false);
                    }}
                    onCancel={() => setAdding(false)}
                />
            )}
            {groupToRemove && (
                <ConfirmDialog
                    open={!!groupToRemove}
                    onOpenChange={open => !open && setGroupToRemove(undefined)}
                    title={t`Remove from all scopes`}
                    confirmLabel={t`Remove`}
                    cancelLabel={t`Cancel`}
                    variant="destructive"
                    description={t`Remove ${roleLabel(groupToRemove)} from ${groupToRemove.assignments.length} scopes?`}
                    onConfirm={() => {
                        onRemove(toValues(groupToRemove));
                        setGroupToRemove(undefined);
                    }}
                />
            )}
        </div>
    );
}

/**
 * The trash button of a Role row. A Role held at a single scope is removed directly, like a
 * chip. A Role held at several scopes asks for confirmation first, since one click revokes it
 * everywhere.
 */
function RemoveRoleButton({
    scopeCount,
    disabled,
    onRemove,
    onConfirmRemove,
}: Readonly<{
    scopeCount: number;
    disabled?: boolean;
    onRemove: () => void;
    onConfirmRemove: () => void;
}>) {
    const { t } = useLingui();
    const single = scopeCount === 1;
    const label = single ? t`Remove role` : t`Remove from all scopes`;
    return (
        <Tooltip>
            <TooltipTrigger
                render={
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={label}
                        disabled={disabled}
                        onClick={() => (single ? onRemove() : onConfirmRemove())}
                    />
                }
            >
                <Trash2 className="h-4 w-4" />
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
        </Tooltip>
    );
}
