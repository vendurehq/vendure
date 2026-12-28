/* eslint-disable no-console */
// This one-time v4.0 migration helper is exported from `@vendure/core/upgrade` for all of 4.x:
// user migrations import it directly, so removing the export would break compilation of any
// committed migration that calls it. It is removed in 5.0.
import { QueryRunner } from 'typeorm';

import { escTable, getExplicitIdClauses, qualifiedTableName } from './migration-sql';

/**
 * @description
 * An API key whose role assignments {@link narrowApiKeyRoleAssignments} changed.
 *
 * @docsCategory migration
 * @docsPage narrowApiKeyRoleAssignments
 * @since 4.0.0
 */
export interface NarrowedApiKey {
    apiKeyId: string | number;
    /** The key's own User, which holds the role assignments. */
    userId: string | number;
    /** The number of global assignments replaced by Store assignments. */
    replacedGlobalAssignments: number;
    /** The number of Store assignments removed because the key did not belong to the Store's Channel. */
    removedStoreAssignments: number;
    /** The number of Store assignments added in place of the global ones. */
    addedStoreAssignments: number;
}

/**
 * @description
 * The result of {@link narrowApiKeyRoleAssignments}.
 *
 * @docsCategory migration
 * @docsPage narrowApiKeyRoleAssignments
 * @since 4.0.0
 */
export interface NarrowApiKeyRoleAssignmentsResult {
    /** The keys which lost reach. Keys whose assignments already matched their Channels are not listed. */
    narrowedKeys: NarrowedApiKey[];
}

interface KeyAssignment {
    apiKeyId: string | number;
    userId: string | number;
    assignmentId: string | number;
    roleId: string | number;
    storeId: string | number | null;
    sellerId: string | number | null;
}

/**
 * @description
 * Keeps an API key from gaining reach in the upgrade to v4.
 *
 * In v3 a key worked only in the Channels it belonged to (the `api_key_channels_channel`
 * table). In v4 a key belongs to no Channel: its reach is exactly the role assignments of its
 * User. {@link migrateRoleAssignmentData} copies the roles of the key's User to every Channel
 * the roles are assigned to, and, by default, turns the grants on the default Channel into global
 * assignments. Left as they are, a key would work in more Stores than it did. This helper
 * narrows the assignments of every key User to the Channels of the key:
 *
 * - A Store assignment in a Store whose Channel the key did not belong to is deleted.
 * - A global assignment is replaced by Store assignments in the Stores of the key's Channels,
 *   limited to the Channels the role was assigned to in the legacy `role_channels_channel`
 *   table, so a key gets no role where v3 gave it none. Call this helper before
 *   {@link removeLegacyRoleData}: it throws if a global assignment is left to replace and the
 *   table is gone.
 * - Roles carrying the `SuperAdmin` permission are kept global, because in v4 SuperAdmin roles
 *   can only be held globally and {@link removeLegacyRoleData} would otherwise delete a
 *   Store-scoped SuperAdmin grant as revoked. This widens a v3 Channel-scoped SuperAdmin API key
 *   to all Stores; each such key is logged as a warning so an operator can review or revoke it.
 *
 * Call it from the same migration as {@link migrateRoleAssignmentData}, **after** that helper
 * and **before** the statements that drop the `api_key_channels_channel` table. TypeORM places
 * those statements first in the generated migration: move them below this call. The helper
 * throws if the table is already gone while key Users hold role assignments, because it can
 * no longer tell which Channels the keys belonged to.
 *
 * It is idempotent, and it logs each key it narrowed.
 *
 * ```ts
 * await migrateRoleAssignmentData(queryRunner);
 * await narrowApiKeyRoleAssignments(queryRunner);
 * await queryRunner.query(`DROP TABLE "api_key_channels_channel"`);
 * ```
 *
 * @since 4.0.0
 * @docsCategory migration
 * @docsPage narrowApiKeyRoleAssignments
 * @docsWeight 0
 */
export async function narrowApiKeyRoleAssignments(
    queryRunner: QueryRunner,
): Promise<NarrowApiKeyRoleAssignmentsResult> {
    const name = (table: string) => qualifiedTableName(queryRunner, table);
    const esc = (column: string) => queryRunner.connection.driver.escape(column);
    const roleAssignmentTable = name('role_assignment');
    const apiKeyTable = name('api_key');
    const apiKeyChannelsTable = name('api_key_channels_channel');
    const roleChannelsTable = name('role_channels_channel');
    const roleTable = name('role');

    if (!(await queryRunner.hasTable(roleAssignmentTable))) {
        throw new Error(
            `The ${roleAssignmentTable} table does not exist. Call narrowApiKeyRoleAssignments() after ` +
                `migrateRoleAssignmentData().`,
        );
    }
    if (!(await queryRunner.hasTable(apiKeyTable))) {
        return { narrowedKeys: [] };
    }

    const assignments: KeyAssignment[] = await queryRunner.query(
        `SELECT ak.${esc('id')} AS ${esc('apiKeyId')}, ak.${esc('userId')} AS ${esc('userId')},
                ra.${esc('id')} AS ${esc('assignmentId')}, ra.${esc('roleId')} AS ${esc('roleId')},
                ra.${esc('storeId')} AS ${esc('storeId')}, ra.${esc('sellerId')} AS ${esc('sellerId')}
         FROM ${escTable(queryRunner, apiKeyTable)} ak
         INNER JOIN ${escTable(queryRunner, roleAssignmentTable)} ra ON ra.${esc('userId')} = ak.${esc('userId')}`,
    );
    if (!(await queryRunner.hasTable(apiKeyChannelsTable))) {
        if (assignments.length > 0) {
            throw new Error(
                `The ${apiKeyChannelsTable} table does not exist, but ${assignments.length} role ` +
                    'assignments belong to API key Users. Without the table the Channels the keys belonged ' +
                    'to are unknown, so their reach cannot be narrowed to them. Call ' +
                    'narrowApiKeyRoleAssignments() before the statements which drop the table.',
            );
        }
        return { narrowedKeys: [] };
    }
    if (assignments.length === 0) {
        return { narrowedKeys: [] };
    }

    const channelRows: Array<{ apiKeyId: string | number; channelId: string | number }> =
        await queryRunner.query(
            `SELECT ${esc('apiKeyId')} AS ${esc('apiKeyId')}, ${esc('channelId')} AS ${esc('channelId')}
             FROM ${escTable(queryRunner, apiKeyChannelsTable)}`,
        );
    const channelsOfKey = new Map<string, Array<string | number>>();
    for (const { apiKeyId, channelId } of channelRows) {
        channelsOfKey.set(String(apiKeyId), [...(channelsOfKey.get(String(apiKeyId)) ?? []), channelId]);
    }
    // Where each role was assigned in v3, if the legacy table is still there
    let rolesOfChannel: Map<string, Set<string>> | undefined;
    if (await queryRunner.hasTable(roleChannelsTable)) {
        const rows: Array<{ roleId: string | number; channelId: string | number }> = await queryRunner.query(
            `SELECT ${esc('roleId')} AS ${esc('roleId')}, ${esc('channelId')} AS ${esc('channelId')}
             FROM ${escTable(queryRunner, roleChannelsTable)}`,
        );
        rolesOfChannel = new Map();
        for (const { roleId, channelId } of rows) {
            const key = String(channelId);
            rolesOfChannel.set(key, (rolesOfChannel.get(key) ?? new Set()).add(String(roleId)));
        }
    }

    // Roles carrying the SuperAdmin permission can only be held globally in v4, and
    // removeLegacyRoleData() treats a Store-scoped SuperAdmin grant as revoked.
    const superAdminRoleIds = new Set<string>();
    if (await queryRunner.hasTable(roleTable)) {
        const roleRows: Array<{ id: string | number; permissions: string | null }> = await queryRunner.query(
            `SELECT ${esc('id')} AS ${esc('id')}, ${esc('permissions')} AS ${esc('permissions')}
             FROM ${escTable(queryRunner, roleTable)}`,
        );
        for (const row of roleRows) {
            if ((row.permissions ?? '').split(',').includes('SuperAdmin')) {
                superAdminRoleIds.add(String(row.id));
            }
        }
    }

    if (
        !rolesOfChannel &&
        assignments.some(
            a => a.storeId == null && a.sellerId == null && !superAdminRoleIds.has(String(a.roleId)),
        )
    ) {
        throw new Error(
            `The ${roleChannelsTable} table does not exist, but API key Users hold global role ` +
                'assignments. Without the table the Channels each role was assigned to in v3 are unknown, ' +
                'so a global assignment cannot be narrowed without giving the key a role where v3 did ' +
                'not. Call narrowApiKeyRoleAssignments() before removeLegacyRoleData().',
        );
    }
    const idInsert = await getExplicitIdClauses(queryRunner, roleAssignmentTable);
    const existingStoreAssignments = new Set(
        assignments
            .filter(a => a.storeId != null)
            .map(a => `${String(a.userId)}:${String(a.roleId)}:${String(a.storeId)}`),
    );
    const narrowed = new Map<string, NarrowedApiKey>();
    const getReport = (a: KeyAssignment): NarrowedApiKey => {
        const key = String(a.apiKeyId);
        let report = narrowed.get(key);
        if (!report) {
            report = {
                apiKeyId: a.apiKeyId,
                userId: a.userId,
                replacedGlobalAssignments: 0,
                removedStoreAssignments: 0,
                addedStoreAssignments: 0,
            };
            narrowed.set(key, report);
        }
        return report;
    };
    const deleteAssignment = (assignmentId: string | number) =>
        queryRunner.query(
            `DELETE FROM ${escTable(queryRunner, roleAssignmentTable)} WHERE ${esc('id')} = ${literal(assignmentId)}`,
        );

    const superAdminKeysPreserved = new Map<string, { apiKeyId: string | number; userId: string | number }>();
    for (const a of assignments) {
        const channels = channelsOfKey.get(String(a.apiKeyId)) ?? [];
        if (a.sellerId != null) {
            // v3 had no Sellers in role grants, so this is not a copy of anything
            continue;
        }
        if (superAdminRoleIds.has(String(a.roleId))) {
            // SuperAdmin roles stay global so removeLegacyRoleData() preserves them
            superAdminKeysPreserved.set(String(a.apiKeyId), {
                apiKeyId: a.apiKeyId,
                userId: a.userId,
            });
            continue;
        }
        if (a.storeId != null) {
            if (!channels.some(c => String(c) === String(a.storeId))) {
                await deleteAssignment(a.assignmentId);
                getReport(a).removedStoreAssignments++;
            }
            continue;
        }
        // A global assignment: replace it by the Stores of the key's Channels
        for (const channelId of channels) {
            const assignedInV3 = rolesOfChannel?.get(String(channelId))?.has(String(a.roleId));
            const exists = existingStoreAssignments.has(
                `${String(a.userId)}:${String(a.roleId)}:${String(channelId)}`,
            );
            if (!assignedInV3 || exists) {
                continue;
            }
            await queryRunner.query(
                `INSERT INTO ${escTable(queryRunner, roleAssignmentTable)}
                 (${idInsert.columns}${esc('userId')}, ${esc('roleId')}, ${esc('storeId')})
                 SELECT ${idInsert.select}${literal(a.userId)}, ${literal(a.roleId)}, ${literal(channelId)}`,
            );
            existingStoreAssignments.add(`${String(a.userId)}:${String(a.roleId)}:${String(channelId)}`);
            getReport(a).addedStoreAssignments++;
        }
        await deleteAssignment(a.assignmentId);
        getReport(a).replacedGlobalAssignments++;
    }

    for (const key of superAdminKeysPreserved.values()) {
        console.warn(
            `API key ${String(key.apiKeyId)} (User ${String(key.userId)}) holds a SuperAdmin role ` +
                'which was kept global: in v4 SuperAdmin roles apply across all Stores. Review this ' +
                'key and revoke or replace it with a Store-scoped role if global access is unintended.',
        );
    }
    const narrowedKeys = [...narrowed.values()];
    for (const key of narrowedKeys) {
        console.log(
            `Narrowed API key ${String(key.apiKeyId)} (User ${String(key.userId)}) to the Channels it ` +
                `belonged to: replaced ${key.replacedGlobalAssignments} global assignments with ` +
                `${key.addedStoreAssignments} Store assignments, removed ${key.removedStoreAssignments} ` +
                'other Store assignments.',
        );
    }
    console.log(`Narrowed ${narrowedKeys.length} API keys to the Channels they belonged to.`);
    return { narrowedKeys };
}

function literal(id: string | number): string {
    return typeof id === 'number' ? String(id) : `'${id.replace(/'/g, "''")}'`;
}
