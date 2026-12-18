/* eslint-disable no-console */
// This one-time v4.0 migration helper must remain exported indefinitely: user migrations
// import it directly, so removing the export would break compilation of any committed
// migration that calls it. The guards against the already-migrated state make it a safe no-op
// once the migration has run. The InitializerService also runs its checks on bootstrap, to
// refuse to start on a database which still holds unmigrated grants.
import {
    CUSTOMER_ROLE_CODE,
    ROLE_EDITOR_ROLE_CODE,
    ROLE_EDITOR_ROLE_DESCRIPTION,
    SUPER_ADMIN_ROLE_CODE,
} from '@vendure/common/lib/shared-constants';
import { QueryRunner, Table } from 'typeorm';

import { LEGACY_PERMISSIONS } from '../common/legacy-permissions';

import { escTable, getExplicitIdClauses, qualifiedTableName } from './migration-sql';
import { PURE_SELLER_KIND, SELLER_CHANNEL_TABLE } from './seller-channel-record';
import { V3_DEFAULT_CHANNEL_CODE } from './v3-channels';
import { narrowApiKeyRoleAssignments } from './v4_0_api_key_scope';

// Imported from here by other helpers
export { escTable, qualifiedTableName };

const MIGRATION_GUIDE_URL =
    'https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/role-assignments';

/**
 * @description
 * Where {@link migrateRoleAssignmentData} puts the v3 grants on the default Channel:
 *
 * - `'global'`: as global assignments, which hold in every Store, including Stores created
 *   later, and for the operations which apply only globally, such as editing global entities.
 *   In v3 the default Channel saw the data of every Channel, so this is the closest match. It
 *   widens those Administrators to the Stores their Roles were not granted in. This is the
 *   default.
 * - `'store'`: in the default Channel's Store, like the grants on any other Channel. Each
 *   Administrator keeps exactly the Stores they had, but loses the operations which apply only
 *   globally.
 *
 * {@link previewRoleAssignmentMigration} lists the Administrators this applies to.
 *
 * @docsCategory migration
 * @docsPage migrateRoleAssignmentData
 * @since 4.0.0
 */
export type DefaultChannelAssignments = 'store' | 'global';

/**
 * @description
 * Options of {@link migrateRoleAssignmentData}.
 *
 * @docsCategory migration
 * @docsPage migrateRoleAssignmentData
 * @since 4.0.0
 */
export interface RoleAssignmentMigrationOptions {
    /**
     * @description
     * Where the grants on the default Channel go, see {@link DefaultChannelAssignments}.
     *
     * @default 'global'
     */
    defaultChannelAssignments?: DefaultChannelAssignments;
}

/**
 * @description
 * The first step of the role assignment migration. Populates the `role_assignment` table
 * from the pre-v4 `user_roles_role` and `role_channels_channel` join tables. In v3 a User
 * received each of their Roles' permissions on every Channel the Role was assigned to, so the
 * effective grants are the cross product of the two join tables. Each grant becomes one
 * `role_assignment` row:
 *
 * - **A grant on a Channel** becomes a Store assignment, in the Store of that Channel. Every
 *   Channel has a Store with the same id (see {@link migrateChannelsToStores}), so call this
 *   helper after `migrateChannelsToStores()`. It throws if a Channel has no Store.
 * - **A grant on the default Channel** becomes a global assignment by default. With
 *   `defaultChannelAssignments: 'store'` it becomes a Store assignment in the default
 *   Channel's Store instead (see {@link DefaultChannelAssignments}).
 * - **A Role carrying the SuperAdmin permission** (the SuperAdmin role) is held globally or
 *   not at all, so each holder receives exactly one global row, whatever
 *   `role_channels_channel` records for the role.
 * - **Customer role**: no rows are written. v4 has no Customer role: Customer permissions
 *   are derived at check time from the Customer's channel memberships (`Authenticated` on
 *   every member Channel), so migrating the old rows (which granted every customer
 *   permissions on every Channel) would both reintroduce that permission leak and write
 *   one row per customer per channel. The Customer role itself is deleted by
 *   {@link removeLegacyRoleData}. If your instance broadened the Customer role's permissions
 *   via a direct repository write, be aware that this customization has no v4 equivalent:
 *   customers hold exactly `Authenticated` on their member Channels.
 * - **Soft-deleted Users**: no rows. v4 removes a User's assignments when it soft-deletes the
 *   Administrator or API key, so a deleted User holds none. Their login already fails, so no
 *   access is lost.
 *
 * After copying, the helper verifies that `role_assignment` holds exactly the grants the
 * legacy tables describe under these rules, and throws if any row is missing or extra. To
 * review the intended behavior changes for your data before migrating, see
 * {@link previewRoleAssignmentMigration}.
 *
 * Every Role gets its owner (see `Role`): a Role assigned to exactly one Channel other than
 * the default Channel becomes owned by that Channel's Store, so it stays private to it. Every
 * other Role (assigned to several Channels, to none, or to the default Channel) and every Role
 * carrying the SuperAdmin permission is global: both owner columns stay null, and it may be
 * assigned in any Store. Its existing grants all stay valid. {@link previewRoleAssignmentMigration}
 * lists the Roles which become global although they were assigned to several Channels.
 *
 * The RoleEditor system role (which bundles the Role CRUD permissions) is created if
 * absent. It is not granted to anyone. Pre-v4 versions gated Role CRUD on the Administrator
 * permissions, and `CreateRole`, `ReadRole`, `UpdateRole` and `DeleteRole` are new in v4, so
 * after migrating only SuperAdmins can create, edit or delete Roles until an actor who may
 * grant RoleEditor grants it.
 *
 * The SuperAdmin role's stored permissions array also gains the new Role CRUD
 * permissions. Pre-v4 versions re-synced that array with all assignable permissions on
 * boot; v4 derives SuperAdmin permissions at check time and no longer re-syncs, so
 * without this step a migrated instance would present a stale permission list on the
 * SuperAdmin role.
 *
 * Finally the helper records when the copy ran, and the `defaultChannelAssignments` option it
 * ran with, in the `role_assignment_migration` table, which {@link removeLegacyRoleData} reads.
 *
 * The legacy tables are left as they are, so v3 servers keep working during a rolling
 * deployment, and v4 servers can change role assignments straight away. Once no
 * v3 server or worker is running, call {@link removeLegacyRoleData}, in the same migration
 * if you stop v3 before migrating, or in a later deployment otherwise.
 *
 * Call this from your migration's `up()` method **after** the generated statements, which
 * create the `role_assignment` table and the owner columns of the `role` table, and **after**
 * `migrateChannelsToStores()`. A generated migration does not touch the legacy tables, so
 * nothing else in it needs to change.
 *
 * The helper is idempotent: once the copy has been recorded, it is skipped. It is safe to
 * re-run, e.g. after a partial failure on MySQL (where DDL is non-transactional).
 *
 * Table names honor the `entityPrefix` of the connection options, and on Postgres the
 * `schema` option.
 *
 * ```ts
 * import { MigrationInterface, QueryRunner } from 'typeorm';
 * import {
 *     migrateChannelsToStores,
 *     migrateRoleAssignmentData,
 *     narrowApiKeyRoleAssignments,
 *     removeLegacyRoleData,
 * } from '\@vendure/core';
 *
 * export class V4Upgrade1234567890 implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         // --- Auto-generated DDL ---
 *         // (Create the role_assignment and store tables, the role owner columns, ...)
 *         // ...
 *
 *         // --- The Stores first: the role assignments refer to them ---
 *         await migrateChannelsToStores(queryRunner);
 *         // --- Copy the role grants, keep the legacy tables for v3 servers ---
 *         await migrateRoleAssignmentData(queryRunner);
 *         // --- Narrow API keys to their Channels, before api_key_channels_channel is dropped ---
 *         await narrowApiKeyRoleAssignments(queryRunner);
 *         // --- Only when no v3 server or worker is running any more ---
 *         await removeLegacyRoleData(queryRunner);
 *     }
 *
 *     public async down(queryRunner: QueryRunner): Promise<any> {
 *         // Auto-generated reverse DDL
 *     }
 * }
 * ```
 *
 * @returns the number of `role_assignment` rows inserted.
 * @since 4.0.0
 * @docsCategory migration
 * @docsPage migrateRoleAssignmentData
 * @docsWeight 0
 */
export async function migrateRoleAssignmentData(
    queryRunner: QueryRunner,
    options: RoleAssignmentMigrationOptions = {},
): Promise<number> {
    const t = getTableNames(queryRunner);
    const defaultChannelAssignments = options.defaultChannelAssignments ?? 'global';
    if (defaultChannelAssignments !== 'store' && defaultChannelAssignments !== 'global') {
        throw new Error(
            `Unknown defaultChannelAssignments option "${String(defaultChannelAssignments)}". ` +
                "Use 'store' or 'global'.",
        );
    }
    const state = await getLegacyTablesState(queryRunner, 'migrateRoleAssignmentData');
    if (state === 'dropped') {
        console.log(
            `The ${t.userRoles} and ${t.roleChannels} tables have already been dropped or do not ` +
                'exist. Skipping role assignment data migration.',
        );
        return 0;
    }
    if (await hasRecordedCopy(queryRunner)) {
        console.log(
            `The role grants have already been copied to the ${t.roleAssignment} table. Skipping ` +
                'role assignment data migration.',
        );
        return 0;
    }
    if (state === 'partly-dropped') {
        throw new Error(
            `The ${t.roleChannels} table does not exist, but ${t.userRoles} does. The legacy role ` +
                'data cannot be migrated.',
        );
    }
    await assertV4Columns(queryRunner);
    await assertEveryChannelHasStore(queryRunner);

    const startedAt = Date.now();
    const rules = await loadMappingRules(queryRunner, defaultChannelAssignments);
    // 1.-2. Copy the grants and verify the result: a mismatch aborts the migration before
    // the copy is recorded.
    const insertedCount = await copyRoleAssignmentGrants(queryRunner, LEGACY_SOURCES(t), rules);
    // 3.-4. Create the RoleEditor role and update the SuperAdmin role.
    await updateSystemRoles(queryRunner);
    // 5. Give the Roles confined to one Channel their Store as owner.
    await assignRoleOwners(queryRunner, LEGACY_SOURCES(t), rules);
    // 6. Record the copy, which removeLegacyRoleData() needs to tell copied rows from rows
    // written by v4 servers since.
    await recordCopy(queryRunner, defaultChannelAssignments);

    console.log(
        `Successfully migrated ${insertedCount} role assignments to the ${t.roleAssignment} table in ` +
            `${formatSecondsSince(startedAt)} s, with the grants on the default Channel ` +
            (defaultChannelAssignments === 'global'
                ? 'as global assignments'
                : "in the default Channel's Store") +
            `. ${await describeRoleAssignmentCounts(queryRunner)} Compare with the counts of ` +
            'previewRoleAssignmentMigration(). The legacy tables ' +
            `${t.userRoles} and ${t.roleChannels} are kept for v3 servers. Once none is running, ` +
            'call removeLegacyRoleData().',
    );
    return insertedCount;
}

/**
 * @description
 * The second step of the role assignment migration. Call it once no v3 server or worker is
 * running: in the same migration as {@link migrateRoleAssignmentData} if you stop v3 before
 * migrating, or from a migration in a later deployment otherwise. Running it stops v3 servers
 * from working.
 *
 * Between the two steps, v3 and v4 servers may both have changed role grants. v4 servers
 * write `role_assignment` and v3 servers write the legacy tables, so this helper first
 * reconciles what it can tell apart, mapping the legacy grants by the same rules, and the same
 * `defaultChannelAssignments` option, as {@link migrateRoleAssignmentData}:
 *
 * - A row which {@link migrateRoleAssignmentData} copied, and which the legacy tables no
 *   longer grant, was revoked on a v3 server. It is deleted, and logged.
 * - A grant which the legacy tables hold and `role_assignment` does not was either removed
 *   on a v4 server or granted on a v3 server after the copy. The two cannot be told apart,
 *   so it is logged and not applied. Grant it again with `assignRolesToUser` if needed.
 * - Rows written by v4 servers since the copy are left as they are.
 *
 * A Role created on a v3 server since the copy has no owner, so it is global: v4 servers let
 * it be assigned in any Store. If `role_channels_channel` assigns it to exactly one Channel
 * other than the default Channel, this helper makes it owned by that Channel's Store, as
 * {@link migrateRoleAssignmentData} does, unless it has already been assigned elsewhere. Any
 * other such Role stays global.
 *
 * It then **drops** the legacy tables and the `role_assignment_migration` table, and
 * deletes the Customer role. The way back to v3 is the backup taken before the migration,
 * which also holds the pre-v4 grants should you need them later.
 *
 * The helper is idempotent: a partially dropped state is completed, and a fully dropped one
 * is skipped. It is safe to re-run, e.g. after a partial failure on MySQL (where DDL is
 * non-transactional).
 *
 * ```ts
 * import { MigrationInterface, QueryRunner } from 'typeorm';
 * import { removeLegacyRoleData } from '\@vendure/core';
 *
 * export class RemoveLegacyRoleData1234567891 implements MigrationInterface {
 *     public async up(queryRunner: QueryRunner): Promise<any> {
 *         await removeLegacyRoleData(queryRunner);
 *     }
 *
 *     public async down(queryRunner: QueryRunner): Promise<any> {
 *         // Restore the backup taken before the upgrade to go back to v3
 *     }
 * }
 * ```
 *
 * @throws if the legacy tables hold grants which {@link migrateRoleAssignmentData} has not copied
 * @since 4.0.0
 * @docsCategory migration
 */
export async function removeLegacyRoleData(queryRunner: QueryRunner): Promise<void> {
    const t = getTableNames(queryRunner);
    const state = await getLegacyTablesState(queryRunner, 'removeLegacyRoleData');
    // A previous run which stopped between the drops (possible on MySQL, where DDL is not
    // transactional) had already reconciled the grants.
    if (state === 'present') {
        if (!(await hasRecordedCopy(queryRunner))) {
            if (await hasUnmigratedRoleGrants(queryRunner)) {
                throw new Error(
                    `The ${t.userRoles} table holds role grants which have not been copied to the ` +
                        `${t.roleAssignment} table. Call migrateRoleAssignmentData() before ` +
                        `removeLegacyRoleData(). See ${MIGRATION_GUIDE_URL}`,
                );
            }
        } else {
            const rules = await loadMappingRules(queryRunner, await getRecordedOption(queryRunner));
            // 1. Delete the copied rows which v3 servers revoked since the copy.
            await deleteRevokedRoleAssignments(queryRunner, LEGACY_SOURCES(t), rules);
            // 2. Report the grants which cannot be attributed to v3 or v4.
            await reportUnappliedGrants(queryRunner, LEGACY_SOURCES(t), rules);
            // 3. Give the Roles created on v3 servers since the copy their Store as owner, while
            // role_channels_channel still records where they were assigned.
            await assignRoleOwners(queryRunner, LEGACY_SOURCES(t), rules);
        }
    }

    // 4. Drop the legacy tables, user_roles_role after role_channels_channel: a run which
    // stopped in between is recognized by it and completed on the next run.
    for (const tableName of [t.roleChannels, t.userRoles, t.copyRecord]) {
        if (await queryRunner.hasTable(tableName)) {
            await queryRunner.dropTable(tableName);
        }
    }
    // 5. Delete the Customer role, which v4 does not use. With the legacy tables gone,
    // nothing cascades from it.
    await deleteLegacyCustomerRole(queryRunner);
    // 6. Rename the Channel permissions, which v3 servers needed until now
    await renameLegacyPermissions(queryRunner);

    console.log(
        `Removed the legacy tables ${t.userRoles} and ${t.roleChannels} and the Customer role. ` +
            (await describeRoleAssignmentCounts(queryRunner)),
    );
}

/**
 * Creates the RoleEditor role if it does not yet exist, so that a migrated instance
 * presents the same system roles as a fresh one before RoleService.initRoles() runs. It is
 * global: both owner columns are null.
 *
 * Appends the new Role CRUD permissions to the SuperAdmin role's stored permissions
 * array. SuperAdmin access is derived at check time from the SuperAdmin permission, so
 * this changes nothing about what SuperAdmins can do — but pre-v4 versions re-synced the
 * stored array with all assignable permissions on boot and v4 no longer does, so without
 * this a migrated instance would present a stale permission list on the role.
 */
async function updateSystemRoles(queryRunner: QueryRunner): Promise<void> {
    const t = getTableNames(queryRunner);
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const roleIdInsert = await getExplicitIdClauses(queryRunner, t.role);
    const roleCrudPermissions = ['CreateRole', 'ReadRole', 'UpdateRole', 'DeleteRole'];
    const roleEditorPermissions = ['Authenticated', ...roleCrudPermissions];
    const roleColumns =
        `${roleIdInsert.columns}${esc('createdAt')}, ${esc('updatedAt')}, ` +
        `${esc('code')}, ${esc('description')}, ${esc('permissions')}`;
    const roleValues =
        `${roleIdInsert.select}CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, '${ROLE_EDITOR_ROLE_CODE}', ` +
        `'${ROLE_EDITOR_ROLE_DESCRIPTION}', '${roleEditorPermissions.join(',')}'`;
    await queryRunner.query(
        `INSERT INTO ${escTable(queryRunner, t.role)} (${roleColumns})
         SELECT ${roleValues}
         FROM (SELECT 1 AS ${esc('one')}) AS tmp
         WHERE NOT EXISTS (
             SELECT 1 FROM ${escTable(queryRunner, t.role)} r WHERE r.${esc('code')} = '${ROLE_EDITOR_ROLE_CODE}'
         )`,
    );

    const superAdminRoleRows: Array<{ id: string | number; permissions: string }> = await queryRunner.query(
        `SELECT ${esc('id')}, ${esc('permissions')} FROM ${escTable(queryRunner, t.role)}
             WHERE ${esc('code')} = '${SUPER_ADMIN_ROLE_CODE}'`,
    );
    for (const row of superAdminRoleRows) {
        const currentPermissions = row.permissions.split(',');
        const missingPermissions = roleCrudPermissions.filter(
            permission => !currentPermissions.includes(permission),
        );
        if (missingPermissions.length) {
            await queryRunner.query(
                `UPDATE ${escTable(queryRunner, t.role)}
                 SET ${esc('permissions')} = '${[...currentPermissions, ...missingPermissions].join(',')}'
                 WHERE ${esc('id')} = ${toIdLiteral(row.id)}`,
            );
        }
    }
}

/**
 * Makes each Role which is assigned to exactly one Channel other than the default Channel in
 * `role_channels_channel`, and has no owner yet, owned by that Channel's Store. Every other
 * Role keeps null owner columns, which makes it global. Skipped are the Customer role, Roles
 * carrying the SuperAdmin permission (which can only be held globally), Roles whose Channel has
 * no Store yet, and Roles already assigned at another scope in `role_assignment`, which a
 * Store owner would make invalid. Owners set by v4 servers are kept, so it is safe to call again.
 *
 * A Role confined to one Channel has its v3 grants on that Channel only, so all of them stay
 * valid under the v4 rule that a Role owned by a Store may be assigned only there.
 */
async function assignRoleOwners(
    queryRunner: QueryRunner,
    sources: SourceTables,
    rules: MappingRules,
): Promise<void> {
    const t = getTableNames(queryRunner);
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const roleId = `${escTable(queryRunner, t.role)}.${esc('id')}`;
    const rcTable = escTable(queryRunner, sources.roleChannels);
    const notOnDefaultChannel =
        rules.defaultChannelId == null
            ? ''
            : `AND NOT EXISTS (
                 SELECT 1 FROM ${rcTable} rc WHERE rc.${esc('roleId')} = ${roleId}
                 AND rc.${esc('channelId')} = ${rules.defaultChannelId}
             )`;
    const notSuperAdmin = rules.superAdminRoleIds.length
        ? `AND ${roleId} NOT IN (${rules.superAdminRoleIds.join(', ')})`
        : '';
    // A scalar subquery with LIMIT rather than MIN(): Postgres has no MIN() for uuid columns.
    // The subqueries do not read the role table itself, which MySQL would refuse in an UPDATE.
    await queryRunner.query(
        `UPDATE ${escTable(queryRunner, t.role)}
         SET ${esc('ownerStoreId')} = (
             SELECT rc.${esc('channelId')} FROM ${rcTable} rc
             WHERE rc.${esc('roleId')} = ${roleId}
             LIMIT 1
         )
         WHERE ${esc('ownerStoreId')} IS NULL
         AND ${esc('ownerSellerId')} IS NULL
         AND ${esc('code')} <> '${CUSTOMER_ROLE_CODE}'
         ${notSuperAdmin}
         AND (
             SELECT COUNT(*) FROM ${rcTable} rc
             WHERE rc.${esc('roleId')} = ${roleId}
         ) = 1
         ${notOnDefaultChannel}
         AND EXISTS (
             SELECT 1 FROM ${rcTable} rc
             INNER JOIN ${escTable(queryRunner, t.store)} s ON s.${esc('id')} = rc.${esc('channelId')}
             WHERE rc.${esc('roleId')} = ${roleId}
         )
         AND NOT EXISTS (
             SELECT 1 FROM ${escTable(queryRunner, t.roleAssignment)} ra
             WHERE ra.${esc('roleId')} = ${roleId}
             AND (
                 ra.${esc('storeId')} IS NULL
                 OR ra.${esc('sellerId')} IS NOT NULL
                 OR ra.${esc('storeId')} NOT IN (
                     SELECT rc.${esc('channelId')} FROM ${rcTable} rc WHERE rc.${esc('roleId')} = ${roleId}
                 )
             )
         )`,
    );
}

/**
 * Deletes the legacy Customer role. Throws, changing nothing, while `role_assignment` holds
 * rows of it: its `roleId` foreign key cascades, so deleting the role would remove them
 * with no `RoleAssignmentEvent` and no session eviction.
 */
/**
 * Renames the v3 Channel permissions of every Role to the Store permissions which replace them
 * (`CreateChannel` to `CreateStore`, and so on), dropping a duplicate. v4 servers read them so
 * before (see `Role`), but v3 servers need the old names while they run.
 */
async function renameLegacyPermissions(queryRunner: QueryRunner): Promise<void> {
    const t = getTableNames(queryRunner);
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const rows: Array<{ id: string | number; permissions: string | null }> = await queryRunner.query(
        `SELECT ${esc('id')}, ${esc('permissions')} FROM ${escTable(queryRunner, t.role)}`,
    );
    for (const row of rows) {
        const permissions = (row.permissions ?? '').split(',').filter(p => p !== '');
        if (!permissions.some(permission => LEGACY_PERMISSIONS.has(permission))) {
            continue;
        }
        const renamed = Array.from(
            new Set(permissions.map(permission => LEGACY_PERMISSIONS.get(permission) ?? permission)),
        );
        await queryRunner.query(
            `UPDATE ${escTable(queryRunner, t.role)} SET ${esc('permissions')} = '${renamed.join(',')}'
             WHERE ${esc('id')} = ${toIdLiteral(row.id)}`,
        );
    }
}

async function deleteLegacyCustomerRole(queryRunner: QueryRunner): Promise<void> {
    const t = getTableNames(queryRunner);
    if (!(await queryRunner.hasTable(t.role))) {
        return;
    }
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const customerRoleRows: Array<{ id: string | number }> = await queryRunner.query(
        `SELECT ${esc('id')} FROM ${escTable(queryRunner, t.role)} WHERE ${esc('code')} = '${CUSTOMER_ROLE_CODE}'`,
    );
    if (!customerRoleRows.length) {
        return;
    }
    await assertNoCustomerRoleAssignments(queryRunner);
    for (const row of customerRoleRows) {
        await queryRunner.query(
            `DELETE FROM ${escTable(queryRunner, t.role)} WHERE ${esc('id')} = ${toIdLiteral(row.id)}`,
        );
    }
}

type LegacyTablesState = 'present' | 'partly-dropped' | 'dropped';

/**
 * Whether the legacy tables are both present, both dropped, or partly dropped: a run of
 * {@link removeLegacyRoleData} stopped after dropping `role_channels_channel` and before
 * dropping `user_roles_role`. Throws when the role_assignment table has not been created
 * yet, or when only `role_channels_channel` is left, which no run of the helpers leaves
 * behind.
 */
async function getLegacyTablesState(
    queryRunner: QueryRunner,
    helperName: string,
): Promise<LegacyTablesState> {
    const t = getTableNames(queryRunner);
    if (!(await queryRunner.hasTable(t.roleAssignment))) {
        throw new Error(
            `The ${t.roleAssignment} table does not exist. Call ${helperName}() after ` +
                `the part of your migration which creates the ${t.roleAssignment} table.`,
        );
    }
    const hasUserRoles = await queryRunner.hasTable(t.userRoles);
    const hasRoleChannels = await queryRunner.hasTable(t.roleChannels);
    if (hasUserRoles && hasRoleChannels) {
        return 'present';
    }
    if (hasUserRoles) {
        return 'partly-dropped';
    }
    if (hasRoleChannels) {
        throw new Error(
            `The ${t.userRoles} table does not exist, but ${t.roleChannels} does. The legacy role ` +
                'data cannot be migrated.',
        );
    }
    return 'dropped';
}

/**
 * Throws unless the generated part of the migration has run: the `role` table has its owner
 * columns and the `role_assignment` table its scope columns.
 */
async function assertV4Columns(queryRunner: QueryRunner): Promise<void> {
    const t = getTableNames(queryRunner);
    const roleTable = await queryRunner.getTable(t.role);
    const roleAssignmentTable = await queryRunner.getTable(t.roleAssignment);
    const missing = [
        ...['ownerStoreId', 'ownerSellerId']
            .filter(column => !roleTable?.findColumnByName(column))
            .map(column => `${t.role}.${column}`),
        ...['storeId', 'sellerId']
            .filter(column => !roleAssignmentTable?.findColumnByName(column))
            .map(column => `${t.roleAssignment}.${column}`),
    ];
    if (missing.length) {
        throw new Error(
            `The column(s) ${missing.join(', ')} do not exist. Call the role assignment migration ` +
                `helpers after the part of your migration which adds them. See ${MIGRATION_GUIDE_URL}`,
        );
    }
}

/**
 * Throws unless every Channel has its Store: a grant on a Channel becomes an assignment in the
 * Store with the Channel's id, which {@link migrateChannelsToStores} writes.
 */
async function assertEveryChannelHasStore(queryRunner: QueryRunner): Promise<void> {
    const t = getTableNames(queryRunner);
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const fix =
        'Call migrateChannelsToStores() before migrateRoleAssignmentData(): the role assignments ' +
        `refer to the Stores. See ${MIGRATION_GUIDE_URL}`;
    if (!(await queryRunner.hasTable(t.store))) {
        throw new Error(`The ${t.store} table does not exist. ${fix}`);
    }
    const rows: Array<{ code: string }> = await queryRunner.query(
        `SELECT c.${esc('code')} AS ${esc('code')} FROM ${escTable(queryRunner, t.channel)} c
         WHERE NOT EXISTS (
             SELECT 1 FROM ${escTable(queryRunner, t.store)} s WHERE s.${esc('id')} = c.${esc('id')}
         )
         ORDER BY c.${esc('id')}`,
    );
    if (rows.length) {
        throw new Error(
            `${rows.length} Channel(s) have no Store: ${rows
                .slice(0, MAX_REPORTED_USERS)
                .map(row => row.code)
                .join(', ')}${rows.length > MAX_REPORTED_USERS ? ', ...' : ''}. ${fix}`,
        );
    }
}

const LEGACY_SOURCES = (t: TableNames): SourceTables => ({
    userRoles: t.userRoles,
    roleChannels: t.roleChannels,
});

/**
 * What the grant queries need to know to map the legacy grants: the id of the default Channel,
 * the ids of the Roles which carry the SuperAdmin permission, as SQL literals, and where the
 * grants on the default Channel go.
 */
interface MappingRules {
    defaultChannelId: string | null;
    superAdminRoleIds: string[];
    defaultChannelAssignments: DefaultChannelAssignments;
    /** The escaped `api_key` table, or `null` when it does not exist. */
    apiKeys: string | null;
    /**
     * The escaped table in which `migrateChannelsFromV3()` recorded the Channels it converted to
     * Sellers, once it has. A grant on such a Channel is held by a Seller assignment.
     */
    sellerChannels: string | null;
}

async function loadMappingRules(
    queryRunner: QueryRunner,
    defaultChannelAssignments: DefaultChannelAssignments,
): Promise<MappingRules> {
    const t = getTableNames(queryRunner);
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const channelRows: Array<{ id: string | number }> = await queryRunner.query(
        `SELECT ${esc('id')} FROM ${escTable(queryRunner, t.channel)} WHERE ${esc('code')} = '${V3_DEFAULT_CHANNEL_CODE}'`,
    );
    // Role.permissions is a simple-array column: comma-joined permission names. A substring
    // match in SQL would also match a custom permission such as "SuperAdminLite".
    const roleRows: Array<{ id: string | number; permissions: string | null }> = await queryRunner.query(
        `SELECT ${esc('id')}, ${esc('permissions')} FROM ${escTable(queryRunner, t.role)}`,
    );
    return {
        defaultChannelId: channelRows.length ? toIdLiteral(channelRows[0].id) : null,
        superAdminRoleIds: roleRows
            .filter(row => (row.permissions ?? '').split(',').includes('SuperAdmin'))
            .map(row => toIdLiteral(row.id)),
        defaultChannelAssignments,
        apiKeys: (await queryRunner.hasTable(qualifiedTableName(queryRunner, 'api_key')))
            ? escTable(queryRunner, qualifiedTableName(queryRunner, 'api_key'))
            : null,
        sellerChannels: (await queryRunner.hasTable(qualifiedTableName(queryRunner, SELLER_CHANNEL_TABLE)))
            ? escTable(queryRunner, qualifiedTableName(queryRunner, SELLER_CHANNEL_TABLE))
            : null,
    };
}

/**
 * The condition that the User of a `role_assignment` row `ra` is an API key's. Under the
 * default `'global'` option, a key's grant on the default Channel is copied as a global
 * assignment, which `narrowApiKeyRoleAssignments()` then replaces with an assignment in the
 * default Store: in v3 a key worked only in its Channels. Either row holds that grant.
 */
function isApiKeyUser(queryRunner: QueryRunner, rules: MappingRules, userColumn: string): string {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    return rules.apiKeys
        ? `EXISTS (SELECT 1 FROM ${rules.apiKeys} k WHERE k.${esc('userId')} = ${userColumn})`
        : '1 = 0';
}

/**
 * Makes `role_assignment` hold exactly the grants the legacy tables describe (see
 * {@link getPendingGrantQueries}), then verifies the result.
 *
 * @returns the number of rows inserted.
 */
async function copyRoleAssignmentGrants(
    queryRunner: QueryRunner,
    sources: SourceTables,
    rules: MappingRules,
): Promise<number> {
    const t = getTableNames(queryRunner);
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const idInsert = await getExplicitIdClauses(queryRunner, t.roleAssignment);
    const countBefore = await countRoleAssignments(queryRunner);
    for (const pendingGrants of getPendingGrantQueries(queryRunner, sources, rules, idInsert.select)) {
        await queryRunner.query(
            `INSERT INTO ${escTable(queryRunner, t.roleAssignment)} (${idInsert.columns}${esc('userId')}, ${esc('roleId')}, ${esc('storeId')})
             ${pendingGrants}`,
        );
    }
    const insertedCount = (await countRoleAssignments(queryRunner)) - countBefore;
    await verifyRoleAssignmentData(queryRunner, sources, rules);
    return insertedCount;
}

/**
 * Records in the `role_assignment_migration` table when the copy ran: the latest
 * `createdAt` of the `role_assignment` rows, which at this point are all copied rows,
 * because v4 refuses to start before the copy. Rows which v4 servers write later have a
 * later `createdAt`. The column takes the type of `role_assignment.createdAt`, so the
 * comparison is exact on every database. It also records the `defaultChannelAssignments`
 * option, by which {@link removeLegacyRoleData} maps the legacy grants again. The row is
 * written last, so a run which stopped earlier is not recorded and copies again.
 */
async function recordCopy(
    queryRunner: QueryRunner,
    defaultChannelAssignments: DefaultChannelAssignments,
): Promise<void> {
    const t = getTableNames(queryRunner);
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const createdAtColumn = (await queryRunner.getTable(t.roleAssignment))?.findColumnByName('createdAt');
    if (!createdAtColumn) {
        throw new Error(`Could not inspect the createdAt column of the ${t.roleAssignment} table.`);
    }
    if (!(await queryRunner.hasTable(t.copyRecord))) {
        await queryRunner.createTable(
            new Table({
                name: t.copyRecord,
                columns: [
                    // A primary key, which some managed MySQL servers require on every table
                    { name: 'id', type: 'integer', isPrimary: true },
                    {
                        name: 'copiedAt',
                        type: createdAtColumn.type,
                        precision: createdAtColumn.precision,
                        isNullable: true,
                    },
                    { name: 'defaultChannelAssignments', type: 'varchar', length: '16', isNullable: true },
                ],
            }),
        );
    }
    await queryRunner.query(
        `INSERT INTO ${escTable(queryRunner, t.copyRecord)} (${esc('id')}, ${esc('copiedAt')}, ${esc('defaultChannelAssignments')})
         SELECT 1, MAX(ra.${esc('createdAt')}), '${defaultChannelAssignments}' FROM ${escTable(queryRunner, t.roleAssignment)} ra`,
    );
}

async function hasRecordedCopy(queryRunner: QueryRunner): Promise<boolean> {
    const t = getTableNames(queryRunner);
    if (!(await queryRunner.hasTable(t.copyRecord))) {
        return false;
    }
    const rows: unknown[] = await queryRunner.query(`SELECT 1 FROM ${escTable(queryRunner, t.copyRecord)}`);
    return rows.length > 0;
}

/**
 * The `defaultChannelAssignments` option the recorded copy ran with.
 */
async function getRecordedOption(queryRunner: QueryRunner): Promise<DefaultChannelAssignments> {
    const t = getTableNames(queryRunner);
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const rows: Array<{ option: string | null }> = await queryRunner.query(
        `SELECT ${esc('defaultChannelAssignments')} AS ${esc('option')} FROM ${escTable(queryRunner, t.copyRecord)}`,
    );
    // A copy recorded without the option put the default Channel's grants in its Store
    return rows[0]?.option === 'global' ? 'global' : 'store';
}

const DELETE_BATCH_SIZE = 500;

/**
 * Deletes the rows which {@link migrateRoleAssignmentData} copied and the legacy tables no
 * longer grant: grants revoked on a v3 server since the copy. Rows written by v4 servers
 * since have a later `createdAt` and are left as they are.
 */
async function deleteRevokedRoleAssignments(
    queryRunner: QueryRunner,
    sources: SourceTables,
    rules: MappingRules,
): Promise<void> {
    const t = getTableNames(queryRunner);
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const revokedQuery = getExtraGrantsQuery(queryRunner, sources, rules, { copiedOnly: true });
    const revoked = await describeGrants(queryRunner, revokedQuery);
    if (revoked.total === 0) {
        return;
    }
    // MySQL cannot delete from a table which a subquery of the same statement reads, so the
    // ids are fetched first and deleted in batches.
    const rows: Array<{ id: string | number }> = await queryRunner.query(
        `SELECT g.${esc('id')} AS ${esc('id')} FROM (${revokedQuery}) g`,
    );
    for (let i = 0; i < rows.length; i += DELETE_BATCH_SIZE) {
        const idLiterals = rows.slice(i, i + DELETE_BATCH_SIZE).map(row => toIdLiteral(row.id));
        await queryRunner.query(
            `DELETE FROM ${escTable(queryRunner, t.roleAssignment)} WHERE ${esc('id')} IN (${idLiterals.join(', ')})`,
        );
    }
    console.log(
        [
            `Deleted ${revoked.total} role assignment(s) which migrateRoleAssignmentData() copied and ` +
                `the ${t.userRoles} and ${t.roleChannels} tables no longer grant, because they were ` +
                'revoked on a v3 server since:',
            ...formatGrantsByUser(revoked.grants),
        ].join('\n'),
    );
}

/**
 * Logs the grants which the legacy tables hold and `role_assignment` does not. Each was either
 * removed on a v4 server or granted on a v3 server after the copy, so none is applied.
 */
async function reportUnappliedGrants(
    queryRunner: QueryRunner,
    sources: SourceTables,
    rules: MappingRules,
): Promise<void> {
    const t = getTableNames(queryRunner);
    const unapplied = await describeGrants(queryRunner, getPendingGrantQueries(queryRunner, sources, rules));
    if (unapplied.total === 0) {
        return;
    }
    console.log(
        [
            `Not applied: ${unapplied.total} grant(s) which the ${t.userRoles} and ${t.roleChannels} ` +
                `tables hold and the ${t.roleAssignment} table does not. Each was either removed on a ` +
                'v4 server or granted on a v3 server after migrateRoleAssignmentData() ran. Grant ' +
                'the ones still needed again with assignRolesToUser:',
            ...formatGrantsByUser(unapplied.grants),
        ].join('\n'),
    );
}

async function countRoleAssignments(queryRunner: QueryRunner): Promise<number> {
    const t = getTableNames(queryRunner);
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const rows: Array<{ count: string | number }> = await queryRunner.query(
        `SELECT COUNT(*) AS ${esc('count')} FROM ${escTable(queryRunner, t.roleAssignment)}`,
    );
    return Number(rows[0].count);
}

async function describeRoleAssignmentCounts(queryRunner: QueryRunner): Promise<string> {
    const t = getTableNames(queryRunner);
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const rows: Array<{ users: string | number; global: string | number | null }> = await queryRunner.query(
        `SELECT COUNT(DISTINCT ${esc('userId')}) AS ${esc('users')},
                SUM(CASE WHEN ${esc('storeId')} IS NULL AND ${esc('sellerId')} IS NULL THEN 1 ELSE 0 END) AS ${esc('global')}
         FROM ${escTable(queryRunner, t.roleAssignment)}`,
    );
    return (
        `It now holds ${await countRoleAssignments(queryRunner)} role assignments for ` +
        `${Number(rows[0].users)} users, of which ${Number(rows[0].global ?? 0)} are global.`
    );
}

function formatSecondsSince(startedAt: number): string {
    return ((Date.now() - startedAt) / 1000).toFixed(1);
}

/**
 * Throws if the pre-v4 `user_roles_role` table still exists under its original name and
 * holds rows which {@link migrateRoleAssignmentData} has not copied: without the copy the
 * `role_assignment` table is empty and every Administrator except the configured superadmin
 * would be locked out.
 *
 * Passes once the copy has been recorded, although the legacy tables still exist: v4 then
 * starts next to v3 servers until {@link removeLegacyRoleData} drops the legacy tables.
 */
export async function assertRoleAssignmentDataMigrated(queryRunner: QueryRunner): Promise<void> {
    if (!(await hasUnmigratedRoleGrants(queryRunner)) || (await hasRecordedCopy(queryRunner))) {
        return;
    }
    const t = getTableNames(queryRunner);
    throw new Error(
        `The pre-v4 ${t.userRoles} table still holds role grants, so they have not been ` +
            `migrated to the ${t.roleAssignment} table, or the migration did not finish. Run ` +
            'migrateRoleAssignmentData() from a database migration before starting Vendure v4, ' +
            'after migrateChannelsToStores(). With dbConnectionOptions.synchronize enabled, Vendure ' +
            `runs it on startup instead. See ${MIGRATION_GUIDE_URL}`,
    );
}

/**
 * Whether the pre-v4 `user_roles_role` table still exists, that is,
 * {@link removeLegacyRoleData} has not run yet.
 */
export function hasLegacyRoleTables(queryRunner: QueryRunner): Promise<boolean> {
    return queryRunner.hasTable(getTableNames(queryRunner).userRoles);
}

/**
 * Called on bootstrap, after the Stores of the Channels have been checked or written (see
 * `ensureStoreMirrorInSync`). With `synchronize` enabled there is no migration to call
 * {@link migrateRoleAssignmentData} and {@link removeLegacyRoleData} from, so unmigrated
 * pre-v4 grants are migrated here, both steps in one transaction, with the default
 * `defaultChannelAssignments` option. Otherwise this is {@link assertRoleAssignmentDataMigrated}.
 *
 * @returns whether a migration ran.
 */
export async function ensureRoleAssignmentDataMigrated(
    queryRunner: QueryRunner,
    options: { synchronize: boolean },
): Promise<boolean> {
    if (!options.synchronize) {
        await assertRoleAssignmentDataMigrated(queryRunner);
        return false;
    }
    if (!(await hasUnmigratedRoleGrants(queryRunner))) {
        return false;
    }
    await queryRunner.startTransaction();
    try {
        await migrateRoleAssignmentData(queryRunner);
        // Keys keep no more reach than they had. The legacy tables are still there, which the
        // narrowing needs. The schema sync leaves the api_key_channels_channel table in place
        // although no entity maps it any more. If it is gone, the narrowing throws, and startup
        // is refused while key Users hold assignments which could not be narrowed.
        await narrowApiKeyRoleAssignments(queryRunner);
        await removeLegacyRoleData(queryRunner);
        await queryRunner.commitTransaction();
        return true;
    } catch (e: unknown) {
        await queryRunner.rollbackTransaction();
        // The server and the worker bootstrap at the same time. If the other process
        // migrated first, this one failed on its drop step and has nothing left to do.
        if (!(await hasUnmigratedRoleGrants(queryRunner))) {
            return false;
        }
        throw e;
    }
}

async function hasUnmigratedRoleGrants(queryRunner: QueryRunner): Promise<boolean> {
    const t = getTableNames(queryRunner);
    if (!(await queryRunner.hasTable(t.userRoles))) {
        return false;
    }
    const rows: unknown[] = await queryRunner.query(
        `SELECT 1 FROM ${escTable(queryRunner, t.userRoles)} LIMIT 1`,
    );
    return rows.length > 0;
}

interface TableNames {
    user: string;
    role: string;
    channel: string;
    store: string;
    roleAssignment: string;
    userRoles: string;
    roleChannels: string;
    copyRecord: string;
}

/**
 * Table names with the `entityPrefix` of the connection options applied, which TypeORM
 * also prefixes join tables with, and on Postgres the `schema` option.
 */
function getTableNames(queryRunner: QueryRunner): TableNames {
    const name = (table: string) => qualifiedTableName(queryRunner, table);
    return {
        user: name('user'),
        role: name('role'),
        channel: name('channel'),
        store: name('store'),
        roleAssignment: name('role_assignment'),
        userRoles: name('user_roles_role'),
        roleChannels: name('role_channels_channel'),
        copyRecord: name('role_assignment_migration'),
    };
}

interface SourceTables {
    userRoles: string;
    roleChannels: string;
}

/**
 * The SELECTs yielding the `(userId, roleId, storeId)` grants, with a null `storeId` for a
 * global one, which the legacy tables grant but `role_assignment` does not yet contain. The
 * migration inserts their results; {@link verifyRoleAssignmentData} requires them to be empty
 * afterwards. `idSelect` prefixes the selected columns with a generated id where the INSERT
 * must supply one.
 *
 * 1. Store grants: the cross product of user_roles_role and role_channels_channel for all
 *    Roles except the Customer role, whose permissions are derived from channel membership,
 *    and the Roles carrying the SuperAdmin permission, in the Store of each Channel. With the
 *    `'global'` option, not on the default Channel.
 * 2. Global grants: one per holder of a Role carrying the SuperAdmin permission, and with the
 *    `'global'` option, one per grant on the default Channel.
 */
function getPendingGrantQueries(
    queryRunner: QueryRunner,
    sources: SourceTables,
    rules: MappingRules,
    idSelect = '',
): string[] {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const t = getTableNames(queryRunner);
    const ra = escTable(queryRunner, t.roleAssignment);
    const notYetAssigned = (scope: string) =>
        `NOT EXISTS (
             SELECT 1 FROM ${ra} ra
             WHERE ra.${esc('userId')} = ur.${esc('userId')}
             AND ra.${esc('roleId')} = ur.${esc('roleId')}
             AND ${scope}
         )`;
    const globalScope = `ra.${esc('storeId')} IS NULL AND ra.${esc('sellerId')} IS NULL`;
    // A pure Seller has no Store: the grants on its Channel are held for the Seller
    const storeOrSellerScope = rules.sellerChannels
        ? `(ra.${esc('storeId')} = rc.${esc('channelId')} OR ra.${esc('sellerId')} IN (
                 SELECT sc.${esc('sellerId')} FROM ${rules.sellerChannels} sc
                 WHERE sc.${esc('channelId')} = rc.${esc('channelId')} AND sc.${esc('kind')} = '${PURE_SELLER_KIND}'))`
        : `ra.${esc('storeId')} = rc.${esc('channelId')}`;
    const isSuperAdminRole = rules.superAdminRoleIds.length
        ? `ur.${esc('roleId')} IN (${rules.superAdminRoleIds.join(', ')})`
        : '1 = 0';
    const fromGrants = `FROM ${escTable(queryRunner, sources.userRoles)} ur
             INNER JOIN ${escTable(queryRunner, t.role)} r ON r.${esc('id')} = ur.${esc('roleId')}
             INNER JOIN ${escTable(queryRunner, t.user)} u ON u.${esc('id')} = ur.${esc('userId')}`;
    const copiedRole = `r.${esc('code')} <> '${CUSTOMER_ROLE_CODE}' AND NOT (${isSuperAdminRole})
             AND u.${esc('deletedAt')} IS NULL`;
    // A NULL of the id type: Postgres reads a plain NULL in a derived table as text, which it
    // then refuses to compare with an id column.
    const typedNull = `NULLIF(ur.${esc('roleId')}, ur.${esc('roleId')})`;
    const defaultToGlobal = rules.defaultChannelAssignments === 'global' && rules.defaultChannelId != null;
    const queries = [
        // Seller channels are still Stores here. The Seller conversion of migrateChannelsFromV3()
        // then gives a "Seller + Store" channel's grants a Seller row each, next to the Store row,
        // and moves a pure Seller's to the Seller.
        `SELECT ${idSelect}ur.${esc('userId')} AS ${esc('userId')}, ur.${esc('roleId')} AS ${esc('roleId')}, rc.${esc('channelId')} AS ${esc('storeId')}
             ${fromGrants}
             INNER JOIN ${escTable(queryRunner, sources.roleChannels)} rc ON rc.${esc('roleId')} = ur.${esc('roleId')}
             WHERE ${copiedRole}
             ${defaultToGlobal ? `AND rc.${esc('channelId')} <> ${String(rules.defaultChannelId)}` : ''}
             AND ${notYetAssigned(storeOrSellerScope)}`,
        `SELECT ${idSelect}ur.${esc('userId')} AS ${esc('userId')}, ur.${esc('roleId')} AS ${esc('roleId')}, ${typedNull} AS ${esc('storeId')}
             ${fromGrants}
             WHERE ${isSuperAdminRole}
             AND u.${esc('deletedAt')} IS NULL
             AND ${notYetAssigned(globalScope)}`,
    ];
    if (defaultToGlobal) {
        queries.push(
            `SELECT ${idSelect}ur.${esc('userId')} AS ${esc('userId')}, ur.${esc('roleId')} AS ${esc('roleId')}, ${typedNull} AS ${esc('storeId')}
             ${fromGrants}
             INNER JOIN ${escTable(queryRunner, sources.roleChannels)} rc ON rc.${esc('roleId')} = ur.${esc('roleId')}
                 AND rc.${esc('channelId')} = ${String(rules.defaultChannelId)}
             WHERE ${copiedRole}
             AND ${notYetAssigned(
                 `(${globalScope} OR (ra.${esc('storeId')} = ${String(rules.defaultChannelId)}
                     AND ${isApiKeyUser(queryRunner, rules, `ra.${esc('userId')}`)}))`,
             )}`,
        );
    }
    return queries;
}

const MAX_REPORTED_USERS = 20;
const MAX_FETCHED_MISMATCHES = 500;

/**
 * The SELECT yielding the `role_assignment` rows the legacy tables do not grant under the
 * v4 rules of {@link getPendingGrantQueries}. With `copiedOnly`, only the rows the recorded
 * copy wrote, so that a User soft-deleted on a v3 server since the copy loses the copied rows.
 * A Seller row is never copied, so it is always extra.
 */
function getExtraGrantsQuery(
    queryRunner: QueryRunner,
    sources: SourceTables,
    rules: MappingRules,
    { copiedOnly = false }: { copiedOnly?: boolean } = {},
): string {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const t = getTableNames(queryRunner);
    const copiedOnlyJoin = copiedOnly
        ? `INNER JOIN ${escTable(queryRunner, t.copyRecord)} m ON ra.${esc('createdAt')} <= m.${esc('copiedAt')}`
        : '';
    const isSuperAdminRole = rules.superAdminRoleIds.length
        ? `ra.${esc('roleId')} IN (${rules.superAdminRoleIds.join(', ')})`
        : '1 = 0';
    const defaultToGlobal = rules.defaultChannelAssignments === 'global' && rules.defaultChannelId != null;
    const isGlobal = `ra.${esc('storeId')} IS NULL AND ra.${esc('sellerId')} IS NULL`;
    const legacyGrant = (channelCondition: string) => `EXISTS (
                     SELECT 1 FROM ${escTable(queryRunner, sources.userRoles)} ur
                     INNER JOIN ${escTable(queryRunner, sources.roleChannels)} rc ON rc.${esc('roleId')} = ur.${esc('roleId')}
                     WHERE ur.${esc('userId')} = ra.${esc('userId')}
                     AND ur.${esc('roleId')} = ra.${esc('roleId')}
                     AND ${channelCondition}
                 )`;
    // The Seller assignments which migrateChannelsFromV3() wrote for a grant on a Seller's Channel.
    // For a Role which the Store of a "Seller + Store" owned, the assignment holds the Seller's
    // copy of it, which has the Role's code.
    const role = escTable(queryRunner, t.role);
    const sellerGrant = rules.sellerChannels
        ? `OR (NOT (${isSuperAdminRole}) AND ra.${esc('storeId')} IS NULL AND ra.${esc('sellerId')} IS NOT NULL
                 AND EXISTS (
                     SELECT 1 FROM ${escTable(queryRunner, sources.userRoles)} ur
                     INNER JOIN ${escTable(queryRunner, sources.roleChannels)} rc ON rc.${esc('roleId')} = ur.${esc('roleId')}
                     INNER JOIN ${rules.sellerChannels} sc ON sc.${esc('channelId')} = rc.${esc('channelId')}
                         AND sc.${esc('sellerId')} = ra.${esc('sellerId')}
                     WHERE ur.${esc('userId')} = ra.${esc('userId')}
                     AND (ur.${esc('roleId')} = ra.${esc('roleId')} OR EXISTS (
                         SELECT 1 FROM ${role} o INNER JOIN ${role} c ON c.${esc('code')} = o.${esc('code')}
                         WHERE o.${esc('id')} = ur.${esc('roleId')} AND c.${esc('id')} = ra.${esc('roleId')}
                         AND o.${esc('ownerStoreId')} = rc.${esc('channelId')}
                         AND c.${esc('ownerSellerId')} = ra.${esc('sellerId')}))
                 ))`
        : '';
    const defaultGlobalGrant = defaultToGlobal
        ? `OR (NOT (${isSuperAdminRole}) AND ${isGlobal}
                 AND ${legacyGrant(`rc.${esc('channelId')} = ${String(rules.defaultChannelId)}`)})`
        : '';
    return `SELECT ra.${esc('id')} AS ${esc('id')}, ra.${esc('userId')} AS ${esc('userId')},
                ra.${esc('roleId')} AS ${esc('roleId')}, ra.${esc('storeId')} AS ${esc('storeId')}
         FROM ${escTable(queryRunner, t.roleAssignment)} ra
         LEFT JOIN ${escTable(queryRunner, t.role)} r ON r.${esc('id')} = ra.${esc('roleId')}
         LEFT JOIN ${escTable(queryRunner, t.user)} u ON u.${esc('id')} = ra.${esc('userId')}
         ${copiedOnlyJoin}
         WHERE u.${esc('deletedAt')} IS NOT NULL OR COALESCE(r.${esc('code')}, '') = '${CUSTOMER_ROLE_CODE}' OR NOT (
             (NOT (${isSuperAdminRole}) AND ra.${esc('sellerId')} IS NULL AND ra.${esc('storeId')} IS NOT NULL
                 ${
                     defaultToGlobal
                         ? `AND (ra.${esc('storeId')} <> ${String(rules.defaultChannelId)}
                             OR ${isApiKeyUser(queryRunner, rules, `ra.${esc('userId')}`)})`
                         : ''
                 }
                 AND ${legacyGrant(`rc.${esc('channelId')} = ra.${esc('storeId')}`)})
             ${sellerGrant}
             OR ((${isSuperAdminRole}) AND ${isGlobal}
                 AND EXISTS (
                     SELECT 1 FROM ${escTable(queryRunner, sources.userRoles)} ur
                     WHERE ur.${esc('userId')} = ra.${esc('userId')}
                     AND ur.${esc('roleId')} = ra.${esc('roleId')}
                 ))
             ${defaultGlobalGrant}
         )`;
}

/**
 * Checks that `role_assignment` holds exactly the grants the legacy tables describe under
 * the v4 rules. Throws on any missing or extra row, naming the affected users, roles and
 * scopes.
 */
async function verifyRoleAssignmentData(
    queryRunner: QueryRunner,
    sources: SourceTables,
    rules: MappingRules,
): Promise<void> {
    const missing = await describeGrants(queryRunner, getPendingGrantQueries(queryRunner, sources, rules));
    const extra = await describeGrants(queryRunner, getExtraGrantsQuery(queryRunner, sources, rules));
    if (missing.total === 0 && extra.total === 0) {
        return;
    }
    const lines = [
        'Role assignment verification failed: the copied role assignments do not match the ' +
            'pre-v4 grants. The legacy tables have not been changed, so the migration can be run ' +
            'again once the cause is fixed. If a Vendure server changed Role grants while the ' +
            'migration ran, run it again once no Role grants are being changed.',
    ];
    if (missing.total) {
        lines.push(
            '',
            `Would lose access (granted before v4, missing after the copy): ${missing.total} grant(s)`,
            ...formatGrantsByUser(missing.grants),
        );
    }
    if (extra.total) {
        lines.push(
            '',
            `Would gain access (present after the copy, not granted before v4): ${extra.total} grant(s)`,
            ...formatGrantsByUser(extra.grants),
        );
    }
    throw new Error(lines.join('\n'));
}

/**
 * Throws if `role_assignment` holds rows of the legacy Customer role. Its `roleId` foreign key
 * cascades, so deleting the role would remove them with no `RoleAssignmentEvent` and no
 * session eviction.
 */
async function assertNoCustomerRoleAssignments(queryRunner: QueryRunner): Promise<void> {
    const t = getTableNames(queryRunner);
    if (!(await queryRunner.hasTable(t.role)) || !(await queryRunner.hasTable(t.roleAssignment))) {
        return;
    }
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const customerGrants = await describeGrants(
        queryRunner,
        `SELECT ra.${esc('userId')} AS ${esc('userId')}, ra.${esc('roleId')} AS ${esc('roleId')}, ra.${esc('storeId')} AS ${esc('storeId')}
         FROM ${escTable(queryRunner, t.roleAssignment)} ra
         INNER JOIN ${escTable(queryRunner, t.role)} r ON r.${esc('id')} = ra.${esc('roleId')}
         WHERE r.${esc('code')} = '${CUSTOMER_ROLE_CODE}'`,
    );
    if (customerGrants.total === 0) {
        return;
    }
    throw new Error(
        [
            `The ${t.roleAssignment} table holds ${customerGrants.total} assignment(s) of the legacy ` +
                'Customer role, granted on a v4 server. Deleting the role would remove them without a ' +
                'RoleAssignmentEvent or a session eviction, so the role has been kept. Remove them ' +
                'with removeRolesFromUser and run removeLegacyRoleData() again.',
            '',
            ...formatGrantsByUser(customerGrants.grants),
        ].join('\n'),
    );
}

interface DescribedGrant {
    userId: string | number;
    userIdentifier: string | null;
    roleId: string | number;
    roleCode: string | null;
    storeId: string | number | null;
    storeCode: string | null;
}

/**
 * Counts the grants the queries yield and fetches up to MAX_FETCHED_MISMATCHES of them with
 * the user identifier, role code and Store code they refer to. A grant on a Channel whose
 * Store does not exist yet is named by the Channel's code, which the Store shares.
 *
 * Each query is counted on its own: MariaDB plans the anti-join of a `UNION ALL` derived
 * table far worse than that of either branch, which made the count about 7x slower at
 * 2M grants.
 */
async function describeGrants(
    queryRunner: QueryRunner,
    grantsQueries: string | string[],
): Promise<{ total: number; grants: DescribedGrant[] }> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const t = getTableNames(queryRunner);
    const queries = Array.isArray(grantsQueries) ? grantsQueries : [grantsQueries];
    let total = 0;
    for (const query of queries) {
        const countRows: Array<{ count: string | number }> = await queryRunner.query(
            `SELECT COUNT(*) AS ${esc('count')} FROM (${query}) g`,
        );
        total += Number(countRows[0].count);
    }
    if (total === 0) {
        return { total, grants: [] };
    }
    const grantsQuery = queries.join(' UNION ALL ');
    const grants: DescribedGrant[] = await queryRunner.query(
        `SELECT g.${esc('userId')} AS ${esc('userId')}, u.${esc('identifier')} AS ${esc('userIdentifier')},
                g.${esc('roleId')} AS ${esc('roleId')}, r.${esc('code')} AS ${esc('roleCode')},
                g.${esc('storeId')} AS ${esc('storeId')}, COALESCE(s.${esc('code')}, c.${esc('code')}) AS ${esc('storeCode')}
         FROM (${grantsQuery}) g
         LEFT JOIN ${escTable(queryRunner, t.user)} u ON u.${esc('id')} = g.${esc('userId')}
         LEFT JOIN ${escTable(queryRunner, t.role)} r ON r.${esc('id')} = g.${esc('roleId')}
         LEFT JOIN ${escTable(queryRunner, t.store)} s ON s.${esc('id')} = g.${esc('storeId')}
         LEFT JOIN ${escTable(queryRunner, t.channel)} c ON c.${esc('id')} = g.${esc('storeId')}
         ORDER BY g.${esc('userId')}, g.${esc('roleId')}, g.${esc('storeId')}
         LIMIT ${MAX_FETCHED_MISMATCHES}`,
    );
    return { total, grants };
}

const GLOBAL_SCOPE_LABEL = 'all Stores (global)';

/**
 * One line per user: `  alice: order-manager on eu-store, store-03; sales on all Stores (global)`.
 */
function formatGrantsByUser(grants: DescribedGrant[]): string[] {
    const byUser = new Map<string, Map<string, string[]>>();
    for (const grant of grants) {
        const user = grant.userIdentifier ?? `user ${grant.userId}`;
        const role = grant.roleCode ?? `role ${grant.roleId}`;
        const scope =
            grant.storeId == null ? GLOBAL_SCOPE_LABEL : (grant.storeCode ?? `store ${grant.storeId}`);
        const roles = byUser.get(user) ?? new Map<string, string[]>();
        roles.set(role, [...(roles.get(role) ?? []), scope]);
        byUser.set(user, roles);
    }
    const lines = [...byUser.entries()]
        .slice(0, MAX_REPORTED_USERS)
        .map(
            ([user, roles]) =>
                `  ${user}: ` +
                [...roles.entries()].map(([role, scopes]) => `${role} on ${scopes.join(', ')}`).join('; '),
        );
    if (byUser.size > MAX_REPORTED_USERS) {
        lines.push(`  ... and more users, not shown`);
    }
    return lines;
}

function toIdLiteral(id: string | number): string {
    return typeof id === 'number' ? String(id) : `'${id.replace(/'/g, "''")}'`;
}
