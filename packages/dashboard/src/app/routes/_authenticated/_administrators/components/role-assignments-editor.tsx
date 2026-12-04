import { ChannelSelector } from '@/vdb/components/shared/channel-selector.js';
import { RoleSelector } from '@/vdb/components/shared/role-selector.js';
import { Button } from '@/vdb/components/ui/button.js';
import { useChannel } from '@/vdb/hooks/use-channel.js';
import { useGrantableRoles } from '@/vdb/hooks/use-grantable-roles.js';
import { useRoles } from '@/vdb/hooks/use-roles.js';
import { isSuperAdminRole } from '@/vdb/utils/is-super-admin-role.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

/** One (Role, Channel) grant in the form value. */
export interface RoleAssignmentPair {
    roleId: string;
    channelId: string;
    /**
     * The scope the pair is assigned at, in the shape of the `roleAssignments` input. The form
     * validates the value against that input, so every emitted pair carries it.
     */
    scope?: AssignmentScope;
}

interface EditorRow {
    key: number;
    roleId: string;
    channelIds: string[];
}

export interface RoleAssignmentsEditorProps {
    value: RoleAssignmentPair[];
    onChange: (value: RoleAssignmentPair[]) => void;
    /**
     * Set for the User of an API key: the Channels the key belongs to. The server refuses
     * grants of the SuperAdmin Role and grants on other Channels for an API key, so they are
     * not offered.
     */
    apiKeyChannelIds?: string[];
}

let nextRowKey = 0;

/**
 * Normalizes form-value pairs into the shape the `roleAssignments` creation input takes. A
 * row mid-edit (no Role picked yet, or a Role with no Channel) is not an assignment and must
 * not reach the input.
 */
export function completeRoleAssignmentPairs(
    pairs: RoleAssignmentPair[] | null | undefined,
): RoleAssignmentPair[] {
    return (pairs ?? [])
        .filter(pair => !!pair?.roleId && !!pair?.channelId)
        .map(({ roleId, channelId, scope }) => ({ roleId, channelId, scope }));
}

/**
 * The scope of an assignment as the Admin API takes and returns it. A Store has the id of its
 * Channel, so a Channel picked in the editor is a STORE scope.
 */
export interface AssignmentScope {
    kind: 'GLOBAL' | 'STORE' | 'SELLER';
    storeId?: string | null;
    sellerId?: string | null;
}

export const GLOBAL_SCOPE: AssignmentScope = { kind: 'GLOBAL' };

export const storeScope = (channelId: string): AssignmentScope => ({ kind: 'STORE', storeId: channelId });

/**
 * Converts the form-value pairs into `RoleAssignmentInput`s. The SuperAdmin Role can only be
 * assigned globally, so it gets the GLOBAL scope however many Channels the row names; every
 * other Role is assigned on the Store of each Channel.
 */
export function toRoleAssignmentInputs(
    pairs: RoleAssignmentPair[] | null | undefined,
    isSuperAdminRoleId: (roleId: string) => boolean,
): Array<{ roleId: string; scope: AssignmentScope }> {
    const inputs = new Map<string, { roleId: string; scope: AssignmentScope }>();
    // The form validation may have stripped the channelId of a pair, leaving its scope.
    for (const { roleId, channelId, scope } of pairs ?? []) {
        if (!roleId || !(scope || channelId)) {
            continue;
        }
        const resolved = scope ?? (isSuperAdminRoleId(roleId) ? GLOBAL_SCOPE : storeScope(channelId));
        inputs.set(`${roleId}|${resolved.kind}|${resolved.storeId ?? resolved.sellerId ?? ''}`, {
            roleId,
            scope: resolved,
        });
    }
    return Array.from(inputs.values());
}

function groupPairsIntoRows(pairs: RoleAssignmentPair[]): EditorRow[] {
    const rows: EditorRow[] = [];
    const rowByRoleId = new Map<string, EditorRow>();
    for (const pair of pairs) {
        let row = rowByRoleId.get(pair.roleId);
        if (!row) {
            row = { key: nextRowKey++, roleId: pair.roleId, channelIds: [] };
            rowByRoleId.set(pair.roleId, row);
            rows.push(row);
        }
        if (!row.channelIds.includes(pair.channelId)) {
            row.channelIds.push(pair.channelId);
        }
    }
    return rows;
}

function flattenRowsIntoPairs(
    rows: EditorRow[],
    isSuperAdminRoleId: (roleId: string) => boolean,
): RoleAssignmentPair[] {
    const pairs: RoleAssignmentPair[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
        if (!row.roleId) {
            continue;
        }
        for (const channelId of row.channelIds) {
            if (!channelId) {
                continue;
            }
            const pairKey = `${row.roleId}|${channelId}`;
            if (!seen.has(pairKey)) {
                seen.add(pairKey);
                pairs.push({
                    roleId: row.roleId,
                    channelId,
                    scope: isSuperAdminRoleId(row.roleId) ? GLOBAL_SCOPE : storeScope(channelId),
                });
            }
        }
    }
    return pairs;
}

function pairsAreEqual(a: RoleAssignmentPair[], b: RoleAssignmentPair[]): boolean {
    if (a.length !== b.length) {
        return false;
    }
    const keys = new Set(a.map(pair => `${pair.roleId}|${pair.channelId}`));
    return b.every(pair => keys.has(`${pair.roleId}|${pair.channelId}`));
}

/**
 * Edits the role assignments of a User being created, as one row per Role listing the
 * Channels that Role is granted on. The form value is the flat list of (roleId, channelId)
 * pairs taken by the `roleAssignments` creation input.
 *
 * Only the Roles and Channels the active user may grant are offered, mirroring the server's
 * `RoleService.canGrant` (the actor holds every permission of the Role on that Channel); the
 * server enforces the same rule on save, this just keeps a combination that cannot be saved
 * from being picked. Once the User exists, assignments are edited through
 * `RoleAssignmentsTable`, one mutation per change.
 *
 * The SuperAdmin Role has no channel scope (it is assigned globally), so its row reads
 * "All Stores" and offers no Channel to pick.
 */
export function RoleAssignmentsEditor({
    value,
    onChange,
    apiKeyChannelIds,
}: Readonly<RoleAssignmentsEditorProps>) {
    const { activeChannel } = useChannel();
    const { t } = useLingui();
    const { roles } = useRoles();
    const { nonGrantableRoleIds, grantableChannelIds } = useGrantableRoles();
    const [rows, setRows] = useState<EditorRow[]>(() =>
        groupPairsIntoRows(completeRoleAssignmentPairs(value)),
    );
    // A row with no Role, or a Role with no Channels, produces no pairs, so it exists only
    // in the UI. External value changes (form reset) are therefore detected by comparing
    // against the pairs last emitted rather than mirrored on every render.
    const lastEmitted = useRef<RoleAssignmentPair[]>(completeRoleAssignmentPairs(value));
    const seededEmptyRow = useRef(false);

    useEffect(() => {
        const incoming = completeRoleAssignmentPairs(value);
        if (!pairsAreEqual(incoming, lastEmitted.current)) {
            lastEmitted.current = incoming;
            setRows(groupPairsIntoRows(incoming));
        }
    }, [value]);

    // Start a User with no assignments off with a row on the active channel, so the common
    // single-channel case is just "pick a role".
    useEffect(() => {
        if (seededEmptyRow.current) {
            return;
        }
        if (completeRoleAssignmentPairs(value).length > 0) {
            seededEmptyRow.current = true;
            return;
        }
        if (activeChannel) {
            seededEmptyRow.current = true;
            setRows(current =>
                current.length === 0
                    ? [{ key: nextRowKey++, roleId: '', channelIds: [activeChannel.id] }]
                    : current,
            );
        }
    }, [value, activeChannel]);

    const emit = (nextRows: EditorRow[]) => {
        setRows(nextRows);
        const pairs = flattenRowsIntoPairs(nextRows, roleId =>
            isSuperAdminRole(roles.find(role => role.id === roleId)),
        );
        lastEmitted.current = pairs;
        onChange(pairs);
    };

    const addRow = () => {
        emit([
            ...rows,
            { key: nextRowKey++, roleId: '', channelIds: activeChannel ? [activeChannel.id] : [] },
        ]);
    };

    return (
        <div className="flex flex-col gap-2">
            {rows.length > 0 && (
                <div className="flex gap-2 text-sm font-medium text-muted-foreground">
                    <div className="flex-1">
                        <Trans>Role</Trans>
                    </div>
                    <div className="flex-[2]">
                        <Trans>Channels</Trans>
                    </div>
                    <div className="w-9" />
                </div>
            )}
            {rows.map(row => (
                <div key={row.key} className="flex items-start gap-2">
                    <div className="flex-1">
                        <RoleSelector
                            multiple={false}
                            value={row.roleId}
                            onChange={roleId =>
                                emit(
                                    rows.map(r =>
                                        r === row
                                            ? {
                                                  ...r,
                                                  roleId,
                                                  // A SuperAdmin row offers no Channel to pick, so give it
                                                  // one to make the pair complete
                                                  channelIds:
                                                      r.channelIds.length === 0 &&
                                                      activeChannel &&
                                                      isSuperAdminRole(roles.find(role => role.id === roleId))
                                                          ? [activeChannel.id]
                                                          : r.channelIds,
                                              }
                                            : r,
                                    ),
                                )
                            }
                            excludeIds={[
                                ...rows.filter(r => r !== row && r.roleId).map(r => r.roleId),
                                ...nonGrantableRoleIds(row.channelIds),
                                ...(apiKeyChannelIds
                                    ? roles.filter(role => isSuperAdminRole(role)).map(role => role.id)
                                    : []),
                            ]}
                        />
                    </div>
                    <div className="flex-[2]">
                        {isSuperAdminRole(roles.find(role => role.id === row.roleId)) ? (
                            <div className="flex h-9 items-center text-sm text-muted-foreground">
                                <Trans>All Stores</Trans>
                            </div>
                        ) : (
                            <ChannelSelector
                                multiple={true}
                                value={row.channelIds}
                                onChange={channelIds =>
                                    emit(rows.map(r => (r === row ? { ...r, channelIds } : r)))
                                }
                                includeIds={grantableChannelIds(row.roleId || undefined).filter(
                                    id => !apiKeyChannelIds || apiKeyChannelIds.includes(id),
                                )}
                                ownChannelsOnly
                                showSelectAll
                            />
                        )}
                    </div>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t`Remove role`}
                        onClick={() => emit(rows.filter(r => r !== row))}
                    >
                        <Trash2 className="h-4 w-4" />
                    </Button>
                </div>
            ))}
            {rows.length === 0 && (
                <div className="text-sm text-muted-foreground">
                    <Trans>No roles assigned</Trans>
                </div>
            )}
            <div>
                <Button type="button" variant="outline" size="sm" onClick={addRow}>
                    <Plus className="h-4 w-4" />
                    <Trans>Add role</Trans>
                </Button>
            </div>
        </div>
    );
}
