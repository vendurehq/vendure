import { Button } from '@/vdb/components/ui/button.js';
import { FieldLabel } from '@/vdb/components/ui/field.js';
import { Switch } from '@/vdb/components/ui/switch.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/vdb/components/ui/tooltip.js';
import { useDynamicTranslations } from '@/vdb/hooks/use-dynamic-translations.js';
import { useGroupedPermissions } from '@/vdb/hooks/use-grouped-permissions.js';
import { ServerConfig } from '@/vdb/providers/server-config.js';
import { Trans } from '@lingui/react/macro';
import { ListRow } from '@vendure-io/ui/components/molecules/list-row';
import { InfoIcon } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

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
    const listRef = useFocusInViewAfterLayoutChange();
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
        // One set of controls for both layouts, so a focused switch stays in the page when the layout
        // changes. The page block (the nearest container) shows the rows as a grid from 50.5rem, where
        // the built-in names fit on one line. A longer name wraps. The page block is the card, so the
        // rows run to its edges.
        <div className="w-full">
            <div
                ref={listRef}
                role="list"
                className="grid grid-cols-1 -ms-(--card-ps) -me-(--card-px) @min-[50.5rem]:grid-cols-[15.25rem_repeat(4,auto)]"
            >
                {groupedPermissions.map(section => (
                    <ListRow
                        // A permission and a group can have the same label, and then the same id
                        key={`${section.permissions[0].name === section.label ? 'permission' : 'group'}-${section.label}`}
                        role="listitem"
                        className="col-span-full grid grid-cols-subgrid gap-0 pe-2 @min-[50.5rem]:border-border/50"
                    >
                        <div
                            role="group"
                            aria-label={getTranslatedText(section.label)}
                            className="col-span-full grid grid-cols-subgrid"
                        >
                            <div className="space-y-2 pt-4 pb-3 pe-2 @min-[50.5rem]:pt-3">
                                <div className="flex items-center gap-2">
                                    <span className="font-semibold text-sm min-w-0 wrap-anywhere">
                                        {getTranslatedText(section.label)}
                                    </span>
                                    <SectionHelp
                                        name={getTranslatedText(section.label)}
                                        description={getTranslatedText(section.description)}
                                        // The tooltip of a switch can show the same text. The keyboard
                                        // reaches it there, unless the switches are read-only.
                                        tabStop={
                                            readonly ||
                                            section.permissions.every(
                                                p => p.description !== section.description,
                                            )
                                        }
                                    />
                                </div>
                                {section.permissions.length > 1 && !readonly && (
                                    <Button
                                        variant="outline"
                                        size="xs"
                                        className="scroll-my-2"
                                        onClick={() => toggleAll(section.permissions)}
                                    >
                                        <Trans>Toggle all</Trans>
                                    </Button>
                                )}
                            </div>
                            <div className="grid grid-cols-2 gap-3 pb-4 pe-2 @min-[50.5rem]:col-span-4 @min-[50.5rem]:grid-cols-subgrid @min-[50.5rem]:gap-0 @min-[50.5rem]:pb-0 @min-[50.5rem]:pe-0">
                                {sortPermissions(section.permissions).map(permission => (
                                    <div key={permission.name} className="min-w-0 p-2 only:col-span-full">
                                        <Tooltip>
                                            <TooltipTrigger
                                                render={
                                                    <div className="flex w-fit max-w-full items-center gap-3 @min-[50.5rem]:w-full @min-[50.5rem]:flex-col @min-[50.5rem]:gap-1.5" />
                                                }
                                            >
                                                <Switch
                                                    className="scroll-my-2"
                                                    id={`${section.id}-${permission.name}`}
                                                    aria-describedby={
                                                        permission.description.trim()
                                                            ? descriptionIdOf(section.id, permission.name)
                                                            : undefined
                                                    }
                                                    checked={value.includes(permission.name)}
                                                    onCheckedChange={checked =>
                                                        setPermission(permission.name, checked)
                                                    }
                                                    disabled={readonly}
                                                />
                                                <FieldLabel
                                                    htmlFor={`${section.id}-${permission.name}`}
                                                    className="min-w-0 cursor-pointer text-xs leading-4 font-normal wrap-anywhere @min-[50.5rem]:text-center @min-[50.5rem]:text-sm @min-[50.5rem]:leading-snug @min-[50.5rem]:font-medium"
                                                    aria-label={getTranslatedText(permission.name)}
                                                >
                                                    {getPermissionLabel(permission, section.label)}
                                                </FieldLabel>
                                                <span
                                                    id={descriptionIdOf(section.id, permission.name)}
                                                    hidden
                                                >
                                                    {getTranslatedText(permission.description)}
                                                </span>
                                            </TooltipTrigger>
                                            <TooltipContent side="top" className="max-w-[250px]">
                                                <div className="text-xs">
                                                    <div className="font-medium">
                                                        {getTranslatedText(permission.name)}
                                                    </div>
                                                    <div className="font-normal mt-1">
                                                        {getTranslatedText(permission.description)}
                                                    </div>
                                                </div>
                                            </TooltipContent>
                                        </Tooltip>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </ListRow>
                ))}
            </div>
        </div>
    );
}

// A permission can have a space in its name, which would end the id in `aria-describedby`
const descriptionIdOf = (sectionId: string, permissionName: string) =>
    encodeURIComponent(`${sectionId}-${permissionName}-description`);

interface SectionHelpProps {
    name: string;
    description: string;
    /** Whether the keyboard can reach the help. The pointer always can. */
    tabStop: boolean;
}

function SectionHelp({ name, description, tabStop }: Readonly<SectionHelpProps>) {
    const descriptionId = useId();
    const [open, setOpen] = useState(false);
    if (!description.trim()) {
        return null;
    }
    const icon = <InfoIcon className="h-3 w-3 shrink-0 text-muted-foreground" />;
    // A press shows the text: after Escape, and on a touch screen, which has no hover
    const showOnPress = { closeOnClick: false, onClick: () => setOpen(true) };

    return (
        <Tooltip open={open} onOpenChange={setOpen}>
            {tabStop ? (
                <TooltipTrigger
                    aria-label={name}
                    aria-describedby={descriptionId}
                    {...showOnPress}
                    className="shrink-0 cursor-default scroll-my-2 rounded-sm outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                    {icon}
                    <span id={descriptionId} hidden>
                        {description}
                    </span>
                </TooltipTrigger>
            ) : (
                <TooltipTrigger render={icon} {...showOnPress} />
            )}
            <TooltipContent side="right" className="max-w-[250px]">
                <p className="text-xs">{description}</p>
            </TooltipContent>
        </Tooltip>
    );
}

/**
 * The list is more than twice as tall as the grid, so a change between them can move the focused control
 * out of the window. This scrolls it back, if it was in view before the change. The CSS alone decides when
 * the layout changes: this reads the number of columns which the CSS gives the element.
 */
function useFocusInViewAfterLayoutChange() {
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const element = ref.current;
        if (!element) {
            return;
        }
        const countColumns = () => getComputedStyle(element).gridTemplateColumns.split(' ').length;
        let columns = countColumns();
        let focused: Element | undefined;
        let wasInView = false;

        const viewObserver = new IntersectionObserver(entries => {
            // With another number of columns this is the view after a layout change which the
            // ResizeObserver has not handled yet. It needs the view from before the change.
            if (countColumns() === columns) {
                wasInView = entries[entries.length - 1].isIntersecting;
            }
        });
        const resizeObserver = new ResizeObserver(() => {
            const newColumns = countColumns();
            if (newColumns === columns) {
                return;
            }
            columns = newColumns;
            if (!focused) {
                return;
            }
            if (wasInView) {
                focused.scrollIntoView({ block: 'nearest' });
            }
            // Read the view again, as the report after the change can be one which was left out above
            viewObserver.disconnect();
            viewObserver.observe(focused);
        });
        const onFocusOut = () => {
            viewObserver.disconnect();
            focused = undefined;
            wasInView = false;
        };
        const onFocusIn = (event: FocusEvent) => {
            onFocusOut();
            focused = event.target as Element;
            viewObserver.observe(focused);
        };

        resizeObserver.observe(element);
        element.addEventListener('focusin', onFocusIn);
        element.addEventListener('focusout', onFocusOut);
        return () => {
            resizeObserver.disconnect();
            viewObserver.disconnect();
            element.removeEventListener('focusin', onFocusIn);
            element.removeEventListener('focusout', onFocusOut);
        };
    }, []);

    return ref;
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
