import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/vdb/components/ui/tooltip.js';
import { api } from '@/vdb/graphql/api.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useDynamicTranslations } from '@/vdb/hooks/use-dynamic-translations.js';
import { useGroupedPermissions } from '@/vdb/hooks/use-grouped-permissions.js';
import { cn } from '@/vdb/lib/utils.js';
import { isSuperAdminRole } from '@/vdb/utils/is-super-admin-role.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { ListRow } from '@vendure-io/ui/components/molecules/list-row';
import { Check, Minus } from 'lucide-react';
import { useState } from 'react';

const rolesByIdDocument = graphql(`
    query RolesById($options: RoleListOptions) {
        roles(options: $options) {
            items {
                id
                code
                description
                permissions
            }
        }
    }
`);

interface RolePermissionsDisplayProps {
    value: string[];
    /**
     * Whether a permission grants anything where these Roles are shown, e.g. not a global-only
     * permission in a Store. A permission it rejects is shown as not granted. Defaults to all.
     */
    appliesTo?: (permission: string) => boolean;
}

const CRUD_ORDER = ['Create', 'Read', 'Update', 'Delete'];

/**
 * Read-only view of the permissions granted by a set of Roles. Shows only the granted
 * permissions by default, with a toggle to the full permission list for auditing what
 * is NOT granted. Both list one row per permission group, with the actions as chips.
 *
 * A Role is a scope-agnostic permission template: where its permissions apply is
 * determined per user by RoleAssignments, so the caller passes the Roles granted
 * in one scope and this is their union in that scope.
 */
export function RolePermissionsDisplay({ value = [], appliesTo }: Readonly<RolePermissionsDisplayProps>) {
    const { t } = useLingui();
    const { getTranslatedText } = useDynamicTranslations();
    const groupedPermissions = useGroupedPermissions();
    const [showAll, setShowAll] = useState(false);

    const { data } = useQuery({
        queryKey: ['rolesById', value],
        queryFn: () =>
            api.query(rolesByIdDocument, {
                options: {
                    filter: {
                        id: { in: value },
                    },
                },
            }),
    });

    const roles = data?.roles.items ?? [];

    // The SuperAdmin Role does not list its permissions: the server grants it every assignable one.
    const assignableNames = new Set(
        groupedPermissions
            .flatMap(group => group.permissions)
            .filter(permission => permission.assignable)
            .map(permission => permission.name),
    );
    const grantingRoles = (permissionName: string) =>
        appliesTo && !appliesTo(permissionName)
            ? []
            : roles.filter(
                  role =>
                      role.permissions.includes(permissionName as any) ||
                      (isSuperAdminRole(role) && assignableNames.has(permissionName)),
              );

    if (!roles.length) return null;

    // CRUD groups carry the entity name in the group label, so their chips show just the
    // action. Non-CRUD permissions form single-permission groups whose label IS the name.
    const crudActionLabels: Record<string, string> = {
        Create: t`Create`,
        Read: t`Read`,
        Update: t`Update`,
        Delete: t`Delete`,
    };
    const actionLabel = (permissionName: string) => {
        const action = CRUD_ORDER.find(prefix => permissionName.startsWith(prefix));
        return action ? crudActionLabels[action] : getTranslatedText(permissionName);
    };
    const sortCrud = (permissions: (typeof groupedPermissions)[number]['permissions']) =>
        [...permissions].sort(
            (a, b) =>
                CRUD_ORDER.findIndex(p => a.name.startsWith(p)) -
                CRUD_ORDER.findIndex(p => b.name.startsWith(p)),
        );

    // Both views list one row per permission group, the entity with its actions as chips. The
    // default view keeps the granted permissions only; "show all" adds the rest, muted.
    const rows = groupedPermissions
        .map(group => ({
            label: group.label,
            permissions: sortCrud(group.permissions)
                .map(permission => ({ ...permission, granted: grantingRoles(permission.name).length > 0 }))
                .filter(permission => showAll || permission.granted),
        }))
        .filter(row => row.permissions.length > 0);
    const hasGranted = rows.some(row => row.permissions.some(permission => permission.granted));

    const permissionTooltip = (permission: { name: string; description: string }, granted: boolean) => (
        <TooltipContent side="top" className="max-w-[250px]">
            <div className="text-xs">
                <div className="font-medium">{getTranslatedText(permission.name)}</div>
                <div className="text-accent-foreground/70 mt-1">
                    {getTranslatedText(permission.description)}
                </div>
                {granted && (
                    <div className="text-accent-foreground/70 mt-1">
                        <Trans>
                            Granted by{' '}
                            {grantingRoles(permission.name)
                                .map(role => role.description || role.code)
                                .join(', ')}
                        </Trans>
                    </div>
                )}
            </div>
        </TooltipContent>
    );

    return (
        <div className="flex flex-col items-start gap-2 w-full">
            {!showAll && !hasGranted ? (
                <p className="py-2 text-sm text-muted-foreground">
                    <Trans>The assigned roles grant no permissions on this channel.</Trans>
                </p>
            ) : (
                // The page block is the card, so the rows run to its edges.
                <div role="list" className="self-stretch -ms-(--card-ps) -me-(--card-px)">
                    {rows.map(row => {
                        const anyGranted = row.permissions.some(permission => permission.granted);
                        const isSingleNonCrud =
                            row.permissions.length === 1 && row.permissions[0].name === row.label;
                        return (
                            <ListRow
                                key={row.label}
                                role="listitem"
                                className="flex-wrap gap-x-4 gap-y-2 py-2.5"
                            >
                                <div
                                    className={cn(
                                        'flex items-center gap-2',
                                        isSingleNonCrud ? 'min-w-0' : 'w-56 shrink-0',
                                    )}
                                >
                                    {anyGranted ? (
                                        <Check className="h-4 w-4 text-success shrink-0" />
                                    ) : (
                                        <Minus className="h-4 w-4 text-muted-foreground/40 shrink-0" />
                                    )}
                                    {isSingleNonCrud ? (
                                        <Tooltip>
                                            <TooltipTrigger
                                                render={
                                                    <span
                                                        className={cn(
                                                            'text-sm font-medium cursor-default min-w-0 wrap-anywhere',
                                                            !anyGranted && 'text-muted-foreground',
                                                        )}
                                                    />
                                                }
                                            >
                                                {getTranslatedText(row.label)}
                                            </TooltipTrigger>
                                            {permissionTooltip(row.permissions[0], anyGranted)}
                                        </Tooltip>
                                    ) : (
                                        <span
                                            className={cn(
                                                'text-sm font-medium min-w-0 wrap-anywhere',
                                                !anyGranted && 'text-muted-foreground',
                                            )}
                                        >
                                            {getTranslatedText(row.label)}
                                        </span>
                                    )}
                                </div>
                                {!isSingleNonCrud && (
                                    <div className="flex flex-wrap gap-1.5">
                                        {row.permissions.map(permission => (
                                            <Tooltip key={permission.name}>
                                                <TooltipTrigger render={<span className="inline-flex" />}>
                                                    <Badge
                                                        variant={permission.granted ? 'default' : 'outline'}
                                                        className={cn(
                                                            'cursor-default',
                                                            !permission.granted &&
                                                                'border-dashed text-muted-foreground opacity-60',
                                                        )}
                                                    >
                                                        {actionLabel(permission.name)}
                                                    </Badge>
                                                </TooltipTrigger>
                                                {permissionTooltip(permission, permission.granted)}
                                            </Tooltip>
                                        ))}
                                    </div>
                                )}
                            </ListRow>
                        );
                    })}
                </div>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={() => setShowAll(current => !current)}>
                {showAll ? <Trans>Show granted only</Trans> : <Trans>Show all permissions</Trans>}
            </Button>
        </div>
    );
}
