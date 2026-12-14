import { Button } from '@/vdb/components/ui/button.js';
import { CardTable } from '@/vdb/components/ui/card.js';
import { FieldLabel } from '@/vdb/components/ui/field.js';
import { Switch } from '@/vdb/components/ui/switch.js';
import { Table, TableBody, TableCell, TableRow } from '@/vdb/components/ui/table.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/vdb/components/ui/tooltip.js';
import { useDynamicTranslations } from '@/vdb/hooks/use-dynamic-translations.js';
import { useGroupedPermissions } from '@/vdb/hooks/use-grouped-permissions.js';
import { ServerConfig } from '@/vdb/providers/server-config.js';
import { Trans } from '@lingui/react/macro';
import { ListRow } from '@vendure-io/ui/components/molecules/list-row';
import { InfoIcon } from 'lucide-react';
import { useMemo } from 'react';

interface PermissionsTableGridProps {
    value: string[];
    onChange: (permissions: string[]) => void;
    readonly?: boolean;
    /**
     * The kind of owner of the role. A role owned by a Store or a Seller cannot hold a
     * permission which does not apply at that kind of scope, so the grid does not offer it.
     */
    ownerKind?: 'GLOBAL' | 'STORE' | 'SELLER';
}

export function PermissionsTableGrid({
    value,
    onChange,
    readonly = false,
    ownerKind = 'GLOBAL',
}: Readonly<PermissionsTableGridProps>) {
    const { getTranslatedText } = useDynamicTranslations();
    const allGroupedPermissions = useGroupedPermissions();
    const groupedPermissions = useMemo(
        () => withPermissionsAppliedAt(allGroupedPermissions, ownerKind),
        [allGroupedPermissions, ownerKind],
    );
    const offered = new Set(groupedPermissions.flatMap(section => section.permissions.map(p => p.name)));
    // A permission which is not offered is dropped on the next change, so that saving the role
    // takes it off a role which held it from before permissions had scopes.
    const emit = (permissions: string[]) =>
        onChange(ownerKind === 'GLOBAL' ? permissions : permissions.filter(p => offered.has(p)));

    const setPermission = (permission: string, checked: boolean) => {
        if (readonly) return;

        const newPermissions = checked ? [...value, permission] : value.filter(p => p !== permission);
        emit(newPermissions);
    };

    const toggleAll = (defs: ServerConfig['permissions']) => {
        if (readonly) return;

        const shouldEnable = defs.some(d => !value.includes(d.name));
        const newPermissions = shouldEnable
            ? [...new Set([...value, ...defs.map(d => d.name)])]
            : value.filter(p => !defs.some(d => d.name === p));
        emit(newPermissions);
    };

    // Extract CRUD operation from permission name (e.g., "CreateAdministrator" -> "Create")
    const getPermissionLabel = (permission: ServerConfig['permissions'][0], groupLabel: string) => {
        const name = permission.name;
        const crudPrefixes = ['Create', 'Read', 'Update', 'Delete'];

        for (const prefix of crudPrefixes) {
            if (name.startsWith(prefix)) {
                // Check if the rest matches the group name (singular form)
                const remainder = name.substring(prefix.length);
                const groupSingular = groupLabel.replace(/s$/, ''); // Simple singularization
                if (remainder.toLowerCase() === groupSingular.toLowerCase().replace(/\s/g, '')) {
                    return prefix;
                }
            }
        }

        // Fallback to full name if not a CRUD operation
        return getTranslatedText(name);
    };

    return (
        <div className="w-full">
            {/* Grid view, for a page block (the nearest container) which is wide enough for it. The page
            block is the card, so the rows run to its edges. The first column fits the longest built-in
            section name, and a longer name wraps. */}
            <CardTable className="hidden @3xl:block my-0 -ms-(--card-ps) -me-(--card-px)">
                <Table>
                    <TableBody>
                        {groupedPermissions.map((section, index) => (
                            <TableRow key={index} className="hover:bg-transparent">
                                <TableCell className="py-3 align-top w-61 min-w-61 whitespace-normal">
                                    <div className="space-y-2">
                                        <div className="flex items-center gap-2">
                                            <span className="font-semibold text-sm min-w-0 wrap-anywhere">
                                                {getTranslatedText(section.label)}
                                            </span>
                                            <Tooltip>
                                                <TooltipTrigger
                                                    render={
                                                        <InfoIcon className="h-3 w-3 shrink-0 text-muted-foreground" />
                                                    }
                                                />
                                                <TooltipContent side="right" className="max-w-[250px]">
                                                    <p className="text-xs">
                                                        {getTranslatedText(section.description)}
                                                    </p>
                                                </TooltipContent>
                                            </Tooltip>
                                        </div>
                                        {section.permissions.length > 1 && !readonly && (
                                            <Button
                                                variant="outline"
                                                size="xs"
                                                onClick={() => toggleAll(section.permissions)}
                                            >
                                                <Trans>Toggle all</Trans>
                                            </Button>
                                        )}
                                    </div>
                                </TableCell>
                                {sortPermissions(section.permissions).map((permission, permIndex) => (
                                    <TableCell
                                        key={permission.name}
                                        className="p-2 text-center align-top min-w-[80px] whitespace-normal"
                                        colSpan={section.permissions.length === 1 ? 4 : 1}
                                    >
                                        <Tooltip>
                                            <TooltipTrigger
                                                render={
                                                    <div className="flex flex-col items-center space-y-1.5" />
                                                }
                                            >
                                                <Switch
                                                    id={`${section.id}-${permission.name}`}
                                                    checked={value.includes(permission.name)}
                                                    onCheckedChange={checked =>
                                                        setPermission(permission.name, checked)
                                                    }
                                                    disabled={readonly}
                                                />
                                                <FieldLabel
                                                    htmlFor={`${section.id}-${permission.name}`}
                                                    className="text-center cursor-pointer wrap-anywhere"
                                                >
                                                    {getPermissionLabel(permission, section.label)}
                                                </FieldLabel>
                                            </TooltipTrigger>
                                            <TooltipContent side="top" className="max-w-[250px]">
                                                <div className="text-xs">
                                                    <div className="font-medium">
                                                        {getTranslatedText(permission.name)}
                                                    </div>
                                                    <div className="text-accent-foreground/70 mt-1">
                                                        {getTranslatedText(permission.description)}
                                                    </div>
                                                </div>
                                            </TooltipContent>
                                        </Tooltip>
                                    </TableCell>
                                ))}
                                {/* Fill remaining columns if less than 4 permissions */}
                                {section.permissions.length < 4 &&
                                    section.permissions.length > 1 &&
                                    Array.from({ length: 4 - section.permissions.length }).map(
                                        (_, fillIndex) => (
                                            <TableCell key={`fill-${fillIndex}`} className="p-3" />
                                        ),
                                    )}
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </CardTable>

            {/* List view, for a narrower page block */}
            <div role="list" className="@3xl:hidden -ms-(--card-ps) -me-(--card-px)">
                {groupedPermissions.map((section, index) => (
                    <ListRow key={index} role="listitem" className="block py-4">
                        <div className="mb-3">
                            <div className="flex items-center gap-2 mb-2">
                                <span className="font-semibold text-sm min-w-0 wrap-anywhere">
                                    {getTranslatedText(section.label)}
                                </span>
                                <Tooltip>
                                    <TooltipTrigger
                                        render={
                                            <InfoIcon className="h-3 w-3 shrink-0 text-muted-foreground" />
                                        }
                                    />
                                    <TooltipContent side="right" className="max-w-[250px]">
                                        <p className="text-xs">{getTranslatedText(section.description)}</p>
                                    </TooltipContent>
                                </Tooltip>
                            </div>
                            {section.permissions.length > 1 && !readonly && (
                                <Button
                                    variant="outline"
                                    size="xs"
                                    onClick={() => toggleAll(section.permissions)}
                                >
                                    <Trans>Toggle all</Trans>
                                </Button>
                            )}
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                            {sortPermissions(section.permissions).map(permission => (
                                <div
                                    key={permission.name}
                                    className="flex items-center space-x-3 p-2 only:col-span-full"
                                >
                                    <Switch
                                        id={`mobile-${section.id}-${permission.name}`}
                                        checked={value.includes(permission.name)}
                                        onCheckedChange={checked => setPermission(permission.name, checked)}
                                        disabled={readonly}
                                    />
                                    <div className="flex-1 min-w-0">
                                        <Tooltip>
                                            <TooltipTrigger
                                                render={
                                                    <label
                                                        htmlFor={`mobile-${section.id}-${permission.name}`}
                                                        className="text-xs cursor-pointer block wrap-anywhere"
                                                        aria-label={getTranslatedText(permission.name)}
                                                    />
                                                }
                                            >
                                                {getPermissionLabel(permission, section.label)}
                                            </TooltipTrigger>
                                            <TooltipContent side="top" className="max-w-[250px]">
                                                <div className="text-xs">
                                                    <div className="font-medium">
                                                        {getTranslatedText(permission.name)}
                                                    </div>
                                                    <div className="text-muted-foreground mt-1">
                                                        {getTranslatedText(permission.description)}
                                                    </div>
                                                </div>
                                            </TooltipContent>
                                        </Tooltip>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </ListRow>
                ))}
            </div>
        </div>
    );
}

/**
 * The grouped permissions which apply at the kind of owner, without the sections which end up
 * empty. A global role may hold every permission.
 */
export function withPermissionsAppliedAt<T extends { permissions: Array<{ scopes?: readonly string[] }> }>(
    sections: T[],
    ownerKind: 'GLOBAL' | 'STORE' | 'SELLER',
): T[] {
    if (ownerKind === 'GLOBAL') {
        return sections;
    }
    return sections
        .map(section => ({
            ...section,
            permissions: section.permissions.filter(p => p.scopes?.includes(ownerKind) ?? true),
        }))
        .filter(section => section.permissions.length > 0);
}

// Sort permissions in CRUD order
const sortPermissions = (permissions: ServerConfig['permissions']) => {
    const crudOrder = ['Create', 'Read', 'Update', 'Delete'];

    return [...permissions].sort((a, b) => {
        // Find the CRUD prefix for each permission
        const aPrefix = crudOrder.find(prefix => a.name.startsWith(prefix));
        const bPrefix = crudOrder.find(prefix => b.name.startsWith(prefix));

        // If both have CRUD prefixes, sort by CRUD order
        if (aPrefix && bPrefix) {
            return crudOrder.indexOf(aPrefix) - crudOrder.indexOf(bPrefix);
        }

        // If only one has CRUD prefix, put it first
        if (aPrefix && !bPrefix) return -1;
        if (!aPrefix && bPrefix) return 1;

        // Otherwise, keep original order
        return 0;
    });
};
