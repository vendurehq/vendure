// This v4.0 migration preview is exported from `@vendure/core/upgrade` for all of 4.x, like the
// migration helpers in v4_0_role_assignments.ts: user scripts import it directly. It only reads
// the database. It is removed in 5.0.
import { CUSTOMER_ROLE_CODE } from '@vendure/common/lib/shared-constants';
import type { DefaultChannelAssignments } from '@vendure/common/lib/upgrade-steps';
import type { QueryRunner } from 'typeorm';

import { LEGACY_PERMISSIONS } from '../common/legacy-permissions';
import type { PermissionDefinition } from '../common/permission-definition';
import { permissionAppliesAt } from '../common/permission-scopes';

import { qualifiedTableName } from './migration-sql';
import { V3_DEFAULT_CHANNEL_CODE } from './v3-channels';

/**
 * @description
 * The intended behavior changes {@link migrateRoleAssignmentData} will cause for a given
 * database, as reported by {@link previewRoleAssignmentMigration}.
 *
 * @docsCategory migration
 * @docsPage previewRoleAssignmentMigration
 * @since 4.0.0
 */
export interface RoleAssignmentMigrationPreview {
    /**
     * @description
     * What {@link migrateRoleAssignmentData} will write in total: the sum of
     * `administrators` and `customersWithRoles`. The migration logs the same numbers when it
     * finishes.
     */
    migration: {
        /**
         * @description
         * The number of Users who will hold at least one `role_assignment` row.
         */
        userCount: number;
        assignmentCount: number;
    };
    /**
     * @description
     * Users holding at least one Role other than the Customer role (Administrators and API
     * keys), except the Customers counted in `customersWithRoles`. Their permissions do not
     * change: every grant is copied, which {@link migrateRoleAssignmentData} verifies before
     * it changes anything. The exception is `defaultChannelAssignments: 'global'` (the default),
     * which widens the Users listed in `defaultChannelGrants`.
     */
    administrators: {
        userCount: number;
        /**
         * @description
         * The number of Users holding a Role which carries the SuperAdmin permission. Each such
         * Role becomes one global assignment.
         */
        superAdminCount: number;
        /**
         * @description
         * The number of `role_assignment` rows the migration will write for these Users.
         */
        assignmentCount: number;
    };
    /**
     * @description
     * Customers who are not Administrators but hold a Role other than the Customer role, for
     * example to unlock B2B features. Their grants are copied like an Administrator's and keep
     * working, but `assignRolesToUser` and `removeRolesFromUser` accept only Administrators
     * and API keys, so these grants cannot be changed through the Admin API after migrating.
     */
    customersWithRoles: {
        userCount: number;
        /**
         * @description
         * The number of `role_assignment` rows the migration will write for these Customers.
         */
        assignmentCount: number;
        roles: Array<{ roleId: string; roleCode: string; holderCount: number }>;
    };
    /**
     * @description
     * The number of distinct Customers who lose access to at least one Channel.
     */
    customersLosingAccess: number;
    /**
     * @description
     * Per Channel, how many Customers lose or gain access. Pre-v4, every holder of the
     * Customer role held its permissions on every Channel the role was assigned to,
     * regardless of membership. In v4, Customers hold `Authenticated` on their member
     * Channels only. A User who keeps access to the Channel through another Role, or as a
     * SuperAdmin, is not counted.
     *
     * The loss is permanent only where the configured {@link CustomerStoreLinkStrategy}
     * declines to link the Customer to the Channel's Store. With the default strategy a signed-in
     * Customer is linked to the Store on their next request there.
     */
    customerChannelChanges: Array<{
        channelId: string;
        channelCode: string;
        customersLosingAccess: number;
        customersGainingAccess: number;
    }>;
    /**
     * @description
     * Permissions the legacy Customer role carried beyond `Authenticated`. v4 removes the
     * Customer role, so Customers lose these on every Channel.
     */
    customerRoleDroppedPermissions: string[];
    /**
     * @description
     * Roles which are held by Users but assigned to no Channel. They granted nothing
     * pre-v4 and produce no assignment rows, so their holders lose nothing, but the
     * holdings disappear.
     */
    rolesWithoutChannels: Array<{ roleId: string; roleCode: string; holderCount: number }>;
    /**
     * @description
     * Roles assigned to more than one Channel. v4 makes them global Roles, with no owner:
     * their existing grants stay valid, but from v4 they may be granted in any Store by an
     * actor who holds their permissions there, and only an actor holding `UpdateRole`
     * globally may edit them. A Role assigned to exactly one Channel other than the default
     * Channel becomes owned by that Channel's Store.
     */
    rolesBecomingGlobal: Array<{ roleId: string; roleCode: string; channelCodes: string[] }>;
    /**
     * @description
     * The grants on the default Channel, other than those of the SuperAdmin and Customer roles,
     * and where `defaultChannelAssignments` puts them. In v3 the default Channel saw the data of
     * every Channel. With `'global'` (the default) they become global assignments, which widens
     * their holders to every other Store, including Stores created later. With `'store'` these
     * grants stay in the default Channel's Store.
     */
    defaultChannelGrants: {
        defaultChannelAssignments: DefaultChannelAssignments;
        assignmentCount: number;
        users: Array<{ userId: string; identifier: string; roleCodes: string[] }>;
    };
    /**
     * @description
     * Roles which become owned by a Store and hold permissions which apply only globally, such
     * as `CreateChannel`. In a Store those permissions grant nothing. They are kept on the Role,
     * because removing them would lose data silently, but the Role cannot be updated until they
     * are removed.
     */
    storeRolesWithGlobalOnlyPermissions: Array<{
        roleId: string;
        roleCode: string;
        channelCode: string;
        permissions: string[];
    }>;
}

/**
 * @description
 * Options of {@link previewRoleAssignmentMigration}.
 *
 * @docsCategory migration
 * @docsPage previewRoleAssignmentMigration
 * @since 4.0.0
 */
export interface RoleAssignmentMigrationPreviewOptions {
    /**
     * @description
     * The `defaultChannelAssignments` option you will pass to {@link migrateRoleAssignmentData}.
     *
     * @default 'global'
     */
    defaultChannelAssignments?: DefaultChannelAssignments;
    /**
     * @description
     * The `authOptions.customPermissions` of your config, so that custom permissions tagged as
     * global-only are counted in `storeRolesWithGlobalOnlyPermissions`.
     *
     * @default []
     */
    customPermissions?: PermissionDefinition[];
}

/**
 * @description
 * Reports, without writing anything, how the v4 role-assignment migration will change
 * effective permissions for the Users of this database. Run it after upgrading the Vendure
 * packages to v4 and **before** running the migration, while the database still has its
 * pre-v4 shape. It is safe to run against a production database.
 *
 * Only intended behavior changes are reported; whether the migration copies the data
 * correctly is verified by {@link migrateRoleAssignmentData} itself.
 *
 * ```ts
 * import { formatRoleAssignmentMigrationPreview, previewRoleAssignmentMigration } from '\@vendure/core/upgrade';
 *
 * const queryRunner = dataSource.createQueryRunner();
 * // Pass the defaultChannelAssignments option you will migrate with
 * const preview = await previewRoleAssignmentMigration(queryRunner, { defaultChannelAssignments: 'global' });
 * console.log(formatRoleAssignmentMigrationPreview(preview));
 * await queryRunner.release();
 * ```
 *
 * @since 4.0.0
 * @docsCategory migration
 * @docsPage previewRoleAssignmentMigration
 * @docsWeight 0
 */
export async function previewRoleAssignmentMigration(
    queryRunner: QueryRunner,
    options: RoleAssignmentMigrationPreviewOptions = {},
): Promise<RoleAssignmentMigrationPreview> {
    const defaultChannelAssignments = options.defaultChannelAssignments ?? 'global';
    const hasLegacyTables =
        (await queryRunner.hasTable(qualifiedTableName(queryRunner, 'user_roles_role'))) &&
        (await queryRunner.hasTable(qualifiedTableName(queryRunner, 'role_channels_channel')));
    if (!hasLegacyTables) {
        throw new Error(
            'The user_roles_role and role_channels_channel tables do not exist. Run ' +
                'previewRoleAssignmentMigration() before running the v4 migration.',
        );
    }
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const table = (name: string) =>
        qualifiedTableName(queryRunner, name)
            .split('.')
            .map(part => esc(part))
            .join('.');
    // The Roles held by Users which are not soft-deleted: the migration writes no rows for a
    // soft-deleted User, whose login fails anyway, so the preview leaves them out too.
    const userRoles = `(SELECT ur0.${esc('userId')} AS ${esc('userId')}, ur0.${esc('roleId')} AS ${esc('roleId')}
         FROM ${table('user_roles_role')} ur0
         INNER JOIN ${table('user')} u0 ON u0.${esc('id')} = ur0.${esc('userId')}
         WHERE u0.${esc('deletedAt')} IS NULL)`;
    const customerRoleId = `(SELECT ${esc('id')} FROM ${table('role')} WHERE ${esc('code')} = '${CUSTOMER_ROLE_CODE}')`;
    // The Roles carrying the SuperAdmin permission, which the migration grants globally. Read in
    // code: Role.permissions is a comma-joined list, which a substring match would misread.
    const roleRows: Array<{ id: string | number; code: string; permissions: string | null }> =
        await queryRunner.query(
            `SELECT ${esc('id')}, ${esc('code')}, ${esc('permissions')} FROM ${table('role')}`,
        );
    const superAdminRoleIds = roleRows
        .filter(row => (row.permissions ?? '').split(',').includes('SuperAdmin'))
        .map(row => toIdLiteral(row.id));
    const isSuperAdminRole = (column: string) =>
        superAdminRoleIds.length ? `${column} IN (${superAdminRoleIds.join(', ')})` : '1 = 0';
    const defaultChannelRows: Array<{ id: string | number }> = await queryRunner.query(
        `SELECT ${esc('id')} FROM ${table('channel')} WHERE ${esc('code')} = '${V3_DEFAULT_CHANNEL_CODE}'`,
    );

    // Counted from set sizes rather than per (customer, channel) pair: the Customer role
    // usually sits on every channel, so the pairs are |customers| x |channels|.
    const superAdminUserIds = `SELECT sa.${esc('userId')} FROM ${userRoles} sa
         WHERE ${isSuperAdminRole(`sa.${esc('roleId')}`)}`;
    // Customer role holders, minus SuperAdmins, who keep access everywhere
    const holderUserIds = `SELECT h.${esc('userId')} FROM ${userRoles} h
         WHERE h.${esc('roleId')} = ${customerRoleId}
         AND h.${esc('userId')} NOT IN (${superAdminUserIds})`;
    const customerRoleChannelIds = `SELECT crc.${esc('channelId')} AS ${esc('channelId')} FROM ${table('role_channels_channel')} crc
         WHERE crc.${esc('roleId')} = ${customerRoleId}`;
    // (holder, channel) pairs, on channels the Customer role covered, where the holder keeps
    // access in v4: as a member of the channel, or through an admin role on it
    const coveredPairs = `SELECT cu.${esc('userId')} AS ${esc('userId')}, ccc.${esc('channelId')} AS ${esc('channelId')}
         FROM ${table('customer')} cu
         INNER JOIN ${table('customer_channels_channel')} ccc ON ccc.${esc('customerId')} = cu.${esc('id')}
         WHERE cu.${esc('deletedAt')} IS NULL
         AND cu.${esc('userId')} IN (${holderUserIds})
         AND ccc.${esc('channelId')} IN (${customerRoleChannelIds})
         UNION
         SELECT ur2.${esc('userId')} AS ${esc('userId')}, rc2.${esc('channelId')} AS ${esc('channelId')}
         FROM ${userRoles} ur2
         INNER JOIN ${table('role_channels_channel')} rc2 ON rc2.${esc('roleId')} = ur2.${esc('roleId')}
         WHERE ur2.${esc('roleId')} <> ${customerRoleId}
         AND ur2.${esc('userId')} IN (${holderUserIds})
         AND rc2.${esc('channelId')} IN (${customerRoleChannelIds})`;

    // Customers holding a copied Role (not the Customer or SuperAdmin role) who are not
    // Administrators: their grants are written like an Administrator's
    const customerWithRolesUserIds = `SELECT cu2.${esc('userId')} FROM ${table('customer')} cu2
         WHERE cu2.${esc('deletedAt')} IS NULL
         AND cu2.${esc('userId')} IS NOT NULL
         AND cu2.${esc('userId')} NOT IN (
             SELECT a.${esc('userId')} FROM ${table('administrator')} a
             WHERE a.${esc('deletedAt')} IS NULL AND a.${esc('userId')} IS NOT NULL
         )
         AND cu2.${esc('userId')} NOT IN (${superAdminUserIds})`;
    // The rows migrateRoleAssignmentData() writes for every Role except the Customer role and
    // the SuperAdmin roles, one per grant whichever defaultChannelAssignments option is used;
    // a SuperAdmin role adds one global row per holder
    const copiedGrants = `SELECT ur.${esc('userId')} AS ${esc('userId')}, ur.${esc('roleId')} AS ${esc('roleId')},
                rc.${esc('channelId')} AS ${esc('channelId')}
         FROM ${userRoles} ur
         INNER JOIN ${table('role_channels_channel')} rc ON rc.${esc('roleId')} = ur.${esc('roleId')}
         INNER JOIN ${table('role')} r ON r.${esc('id')} = ur.${esc('roleId')}
         WHERE r.${esc('code')} <> '${CUSTOMER_ROLE_CODE}' AND NOT (${isSuperAdminRole(`ur.${esc('roleId')}`)})`;

    const channelRows: Array<{ id: string | number; code: string }> = await queryRunner.query(
        `SELECT ${esc('id')}, ${esc('code')} FROM ${table('channel')}`,
    );
    const holderCountRows: CountRow[] = await queryRunner.query(
        `SELECT COUNT(*) AS ${esc('count')} FROM (${holderUserIds}) x`,
    );
    const customerRoleChannelRows: Array<{ channelId: string | number }> =
        await queryRunner.query(customerRoleChannelIds);
    const coveredRows: ChannelCountRow[] = await queryRunner.query(
        `SELECT p.${esc('channelId')} AS ${esc('channelId')}, COUNT(*) AS ${esc('count')}
         FROM (${coveredPairs}) p
         GROUP BY p.${esc('channelId')}`,
    );
    const fullyCoveredRows: CountRow[] = await queryRunner.query(
        `SELECT COUNT(*) AS ${esc('count')} FROM (
             SELECT p.${esc('userId')} FROM (${coveredPairs}) p
             GROUP BY p.${esc('userId')}
             HAVING COUNT(*) = ${customerRoleChannelRows.length}
         ) x`,
    );
    // Members of a channel who did not hold the Customer role there and keep no admin access to it
    const gainingRows: ChannelCountRow[] = await queryRunner.query(
        `SELECT ccc.${esc('channelId')} AS ${esc('channelId')}, COUNT(*) AS ${esc('count')}
         FROM ${table('customer')} cu
         INNER JOIN ${table('customer_channels_channel')} ccc ON ccc.${esc('customerId')} = cu.${esc('id')}
         WHERE cu.${esc('deletedAt')} IS NULL
         AND cu.${esc('userId')} IS NOT NULL
         AND NOT (
             cu.${esc('userId')} IN (${holderUserIds})
             AND ccc.${esc('channelId')} IN (${customerRoleChannelIds})
         )
         AND cu.${esc('userId')} NOT IN (${superAdminUserIds})
         AND NOT EXISTS (
             SELECT 1 FROM ${userRoles} ur2
             INNER JOIN ${table('role_channels_channel')} rc2 ON rc2.${esc('roleId')} = ur2.${esc('roleId')}
             WHERE ur2.${esc('userId')} = cu.${esc('userId')}
             AND ur2.${esc('roleId')} <> ${customerRoleId}
             AND rc2.${esc('channelId')} = ccc.${esc('channelId')}
         )
         GROUP BY ccc.${esc('channelId')}`,
    );
    const adminUserRows: CountRow[] = await queryRunner.query(
        `SELECT COUNT(DISTINCT ur.${esc('userId')}) AS ${esc('count')}
         FROM ${userRoles} ur
         INNER JOIN ${table('role')} r ON r.${esc('id')} = ur.${esc('roleId')}
         WHERE r.${esc('code')} <> '${CUSTOMER_ROLE_CODE}'
         AND ur.${esc('userId')} NOT IN (${customerWithRolesUserIds})`,
    );
    const superAdminRows: Array<{ users: string | number; count: string | number }> = await queryRunner.query(
        `SELECT COUNT(DISTINCT ur.${esc('userId')}) AS ${esc('users')}, COUNT(*) AS ${esc('count')}
         FROM ${userRoles} ur
         WHERE ${isSuperAdminRole(`ur.${esc('roleId')}`)}`,
    );
    const grantRows: CountRow[] = await queryRunner.query(
        `SELECT COUNT(*) AS ${esc('count')} FROM (${copiedGrants}) g
         WHERE g.${esc('userId')} NOT IN (${customerWithRolesUserIds})`,
    );
    const customerGrantRows: Array<{
        roleId: string | number;
        userCount: string | number;
        count: string | number;
    }> = await queryRunner.query(
        `SELECT g.${esc('roleId')} AS ${esc('roleId')}, COUNT(DISTINCT g.${esc('userId')}) AS ${esc('userCount')},
                    COUNT(*) AS ${esc('count')}
             FROM (${copiedGrants}) g
             WHERE g.${esc('userId')} IN (${customerWithRolesUserIds})
             GROUP BY g.${esc('roleId')}`,
    );
    const assignedUserRows: CountRow[] = await queryRunner.query(
        `SELECT COUNT(*) AS ${esc('count')} FROM (
             SELECT g.${esc('userId')} FROM (${copiedGrants}) g
             UNION
             ${superAdminUserIds}
         ) x`,
    );
    const customerWithRolesCountRows: CountRow[] = await queryRunner.query(
        `SELECT COUNT(DISTINCT g.${esc('userId')}) AS ${esc('count')} FROM (${copiedGrants}) g
         WHERE g.${esc('userId')} IN (${customerWithRolesUserIds})`,
    );
    const customerRoleRows: Array<{ permissions: string | null }> = await queryRunner.query(
        `SELECT ${esc('permissions')} FROM ${table('role')} WHERE ${esc('code')} = '${CUSTOMER_ROLE_CODE}'`,
    );
    const rolesWithoutChannelsRows: Array<{
        roleId: string | number;
        roleCode: string;
        holderCount: string | number;
    }> = await queryRunner.query(
        `SELECT r.${esc('id')} AS ${esc('roleId')}, r.${esc('code')} AS ${esc('roleCode')},
                    COUNT(*) AS ${esc('holderCount')}
             FROM ${table('role')} r
             INNER JOIN ${userRoles} ur ON ur.${esc('roleId')} = r.${esc('id')}
             WHERE r.${esc('code')} <> '${CUSTOMER_ROLE_CODE}' AND NOT (${isSuperAdminRole(`r.${esc('id')}`)})
             AND NOT EXISTS (
                 SELECT 1 FROM ${table('role_channels_channel')} rc WHERE rc.${esc('roleId')} = r.${esc('id')}
             )
             GROUP BY r.${esc('id')}, r.${esc('code')}`,
    );

    const multiChannelRoleRows: Array<{
        roleId: string | number;
        roleCode: string;
        channelCode: string;
    }> = await queryRunner.query(
        `SELECT r.${esc('id')} AS ${esc('roleId')}, r.${esc('code')} AS ${esc('roleCode')},
                    c.${esc('code')} AS ${esc('channelCode')}
             FROM ${table('role')} r
             INNER JOIN ${table('role_channels_channel')} rc ON rc.${esc('roleId')} = r.${esc('id')}
             INNER JOIN ${table('channel')} c ON c.${esc('id')} = rc.${esc('channelId')}
             WHERE r.${esc('code')} <> '${CUSTOMER_ROLE_CODE}' AND NOT (${isSuperAdminRole(`r.${esc('id')}`)})
             AND (
                 SELECT COUNT(*) FROM ${table('role_channels_channel')} rc2
                 WHERE rc2.${esc('roleId')} = r.${esc('id')}
             ) > 1`,
    );
    const rolesBecomingGlobal = new Map<
        string,
        { roleId: string; roleCode: string; channelCodes: string[] }
    >();
    for (const row of multiChannelRoleRows) {
        const entry = rolesBecomingGlobal.get(String(row.roleId)) ?? {
            roleId: String(row.roleId),
            roleCode: row.roleCode,
            channelCodes: [],
        };
        entry.channelCodes.push(row.channelCode);
        rolesBecomingGlobal.set(entry.roleId, entry);
    }
    // Roles owned by a Store which hold global-only permissions grant nothing with them there.
    // A Role on exactly one Channel other than the default one becomes owned by its Store.
    const roleChannelRows: Array<{
        roleId: string | number;
        channelId: string | number;
        channelCode: string;
    }> = await queryRunner.query(
        `SELECT rc.${esc('roleId')} AS ${esc('roleId')}, c.${esc('id')} AS ${esc('channelId')},
                    c.${esc('code')} AS ${esc('channelCode')}
             FROM ${table('role_channels_channel')} rc
             INNER JOIN ${table('channel')} c ON c.${esc('id')} = rc.${esc('channelId')}`,
    );
    const customPermissions = options.customPermissions ?? [];
    const storeRolesWithGlobalOnlyPermissions = roleRows.flatMap(role => {
        const channels = roleChannelRows.filter(row => String(row.roleId) === String(role.id));
        if (
            role.code === CUSTOMER_ROLE_CODE ||
            channels.length !== 1 ||
            channels[0].channelCode === V3_DEFAULT_CHANNEL_CODE
        ) {
            return [];
        }
        const permissions = (role.permissions ?? '')
            .split(',')
            // A v3 name is checked under its v4 name, and listed as the role has it
            .filter(
                permission =>
                    permission &&
                    !permissionAppliesAt(
                        LEGACY_PERMISSIONS.get(permission) ?? permission,
                        'store',
                        customPermissions,
                    ),
            );
        return permissions.length
            ? [
                  {
                      roleId: String(role.id),
                      roleCode: role.code,
                      channelCode: channels[0].channelCode,
                      permissions,
                  },
              ]
            : [];
    });

    const defaultChannelGrantRows: Array<{
        userId: string | number;
        identifier: string;
        roleCode: string;
    }> = defaultChannelRows.length
        ? await queryRunner.query(
              `SELECT g.${esc('userId')} AS ${esc('userId')}, u.${esc('identifier')} AS ${esc('identifier')},
                      r.${esc('code')} AS ${esc('roleCode')}
               FROM (${copiedGrants}) g
               INNER JOIN ${table('user')} u ON u.${esc('id')} = g.${esc('userId')}
               INNER JOIN ${table('role')} r ON r.${esc('id')} = g.${esc('roleId')}
               WHERE g.${esc('channelId')} = ${toIdLiteral(defaultChannelRows[0].id)}`,
          )
        : [];
    const defaultChannelUsers = new Map<
        string,
        { userId: string; identifier: string; roleCodes: string[] }
    >();
    for (const row of defaultChannelGrantRows) {
        const entry = defaultChannelUsers.get(String(row.userId)) ?? {
            userId: String(row.userId),
            identifier: row.identifier,
            roleCodes: [],
        };
        entry.roleCodes.push(row.roleCode);
        defaultChannelUsers.set(entry.userId, entry);
    }

    const holderCount = Number(holderCountRows[0].count);
    const covered = toCountMap(coveredRows);
    const losing = new Map(
        customerRoleChannelRows.map(row => [
            String(row.channelId),
            holderCount - (covered.get(String(row.channelId)) ?? 0),
        ]),
    );
    const gaining = toCountMap(gainingRows);
    const customerChannelChanges = channelRows
        .map(channel => ({
            channelId: String(channel.id),
            channelCode: channel.code,
            customersLosingAccess: losing.get(String(channel.id)) ?? 0,
            customersGainingAccess: gaining.get(String(channel.id)) ?? 0,
        }))
        .filter(change => change.customersLosingAccess > 0 || change.customersGainingAccess > 0);
    // Role.permissions is a simple-array column: comma-joined permission names
    const customerRolePermissions = customerRoleRows[0]?.permissions?.split(',') ?? [];

    const superAdminCount = Number(superAdminRows[0].users);
    const roleCodes = new Map<string, string>(roleRows.map(row => [String(row.id), row.code]));
    const adminAssignmentCount = Number(grantRows[0].count) + Number(superAdminRows[0].count);
    const customerAssignmentCount = customerGrantRows.reduce((sum, row) => sum + Number(row.count), 0);
    return {
        migration: {
            userCount: Number(assignedUserRows[0].count),
            assignmentCount: adminAssignmentCount + customerAssignmentCount,
        },
        administrators: {
            userCount: Number(adminUserRows[0].count),
            superAdminCount,
            assignmentCount: adminAssignmentCount,
        },
        customersWithRoles: {
            userCount: Number(customerWithRolesCountRows[0].count),
            assignmentCount: customerAssignmentCount,
            roles: customerGrantRows.map(row => ({
                roleId: String(row.roleId),
                roleCode: roleCodes.get(String(row.roleId)) ?? '',
                holderCount: Number(row.userCount),
            })),
        },
        customersLosingAccess:
            customerRoleChannelRows.length === 0 ? 0 : holderCount - Number(fullyCoveredRows[0].count),
        customerChannelChanges,
        customerRoleDroppedPermissions: customerRolePermissions.filter(
            permission => permission !== 'Authenticated',
        ),
        rolesWithoutChannels: rolesWithoutChannelsRows.map(row => ({
            roleId: String(row.roleId),
            roleCode: row.roleCode,
            holderCount: Number(row.holderCount),
        })),
        rolesBecomingGlobal: [...rolesBecomingGlobal.values()].map(role => ({
            ...role,
            channelCodes: role.channelCodes.sort((a, b) => a.localeCompare(b)),
        })),
        storeRolesWithGlobalOnlyPermissions,
        defaultChannelGrants: {
            defaultChannelAssignments,
            assignmentCount: defaultChannelGrantRows.length,
            users: [...defaultChannelUsers.values()]
                .map(user => ({ ...user, roleCodes: user.roleCodes.sort((a, b) => a.localeCompare(b)) }))
                .sort((a, b) => a.identifier.localeCompare(b.identifier)),
        },
    };
}

/**
 * @description
 * Renders a {@link RoleAssignmentMigrationPreview} as a human-readable report.
 *
 * @since 4.0.0
 * @docsCategory migration
 * @docsPage previewRoleAssignmentMigration
 */
export function formatRoleAssignmentMigrationPreview(preview: RoleAssignmentMigrationPreview): string {
    const channelChanges = [...preview.customerChannelChanges].sort((a, b) =>
        compareIds(a.channelId, b.channelId),
    );
    const totalLosing = channelChanges.reduce((sum, change) => sum + change.customersLosingAccess, 0);
    const totalGaining = channelChanges.reduce((sum, change) => sum + change.customersGainingAccess, 0);
    const lines: string[] = [
        'Role assignment migration preview',
        '=================================',
        'Read-only: nothing has been changed. This shows what migrateRoleAssignmentData() will do.',
        '',
        sectionHeader('Migration', 'info'),
        ...formatKeyValues([
            ['Users with role assignments', formatCount(preview.migration.userCount)],
            ['Role assignments to be written', formatCount(preview.migration.assignmentCount)],
        ]),
        '',
        `   Estimated migration time: ${formatEstimate(preview.migration.assignmentCount)}, at ` +
            `${formatCount(BENCHMARK_ROWS_PER_SECOND)} rows per second`,
        '   as measured on postgres. The migration logs the same counts and how long it took.',
        '   Time it on a copy of your production database before you plan the downtime.',
    ];

    const widensDefaultChannelGrants =
        preview.defaultChannelGrants.defaultChannelAssignments === 'global' &&
        preview.defaultChannelGrants.users.length > 0;
    lines.push(
        '',
        sectionHeader('Administrators and API keys', widensDefaultChannelGrants ? 'review' : 'no change'),
        ...formatKeyValues([
            ['Users with admin roles', formatCount(preview.administrators.userCount)],
            ['of which SuperAdmins', formatCount(preview.administrators.superAdminCount)],
            ['Role assignments to be written', formatCount(preview.administrators.assignmentCount)],
        ]),
        '',
        '   Every grant on a channel becomes an assignment in the Store of that channel, and',
        '   every SuperAdmin one global assignment. Every administrator and API key keeps exactly',
        '   the permissions they have today, in the same Stores' +
            (widensDefaultChannelGrants ? ', except those widened below.' : '.'),
        '   The migration checks this before it changes anything, and stops if a single grant',
        '   does not match.',
    );

    if (preview.defaultChannelGrants.users.length) {
        const isGlobal = preview.defaultChannelGrants.defaultChannelAssignments === 'global';
        const shown = preview.defaultChannelGrants.users.slice(0, MAX_LISTED_USERS);
        lines.push(
            '',
            sectionHeader('Grants on the default channel', 'review'),
            ...formatKeyValues([
                ['Users', formatCount(preview.defaultChannelGrants.users.length)],
                ['Role assignments', formatCount(preview.defaultChannelGrants.assignmentCount)],
                ['defaultChannelAssignments', `'${preview.defaultChannelGrants.defaultChannelAssignments}'`],
            ]),
            '',
            '   In v3 the default channel saw the data of every channel. These users hold roles on',
            ...(isGlobal
                ? [
                      '   it, which become global assignments: from v4 they hold these roles in every',
                      '   Store, including Stores created later. This widens them to every Store their',
                      "   roles were not granted in. To keep them in the default channel's Store only,",
                      "   migrate with defaultChannelAssignments: 'store'. They then lose the operations",
                      '   which apply only globally, such as editing global entities.',
                  ]
                : [
                      "   it, which stay in the default channel's Store: they keep exactly the Stores",
                      '   they have today, but lose the operations which apply only globally, such as',
                      '   editing global entities. To make them global, so that they hold these roles in',
                      '   every Store including Stores created later, migrate with',
                      "   defaultChannelAssignments: 'global' (the default).",
                  ]),
            '',
            ...formatTable(
                ['User', 'Roles'],
                shown.map(user => [user.identifier, user.roleCodes.join(', ')]),
            ),
            ...(preview.defaultChannelGrants.users.length > shown.length
                ? [`   ... and ${formatCount(preview.defaultChannelGrants.users.length - shown.length)} more`]
                : []),
        );
    }

    if (preview.customersWithRoles.userCount > 0) {
        const roles = [...preview.customersWithRoles.roles].sort((a, b) =>
            a.roleCode.localeCompare(b.roleCode),
        );
        lines.push(
            '',
            sectionHeader('Customers holding other roles', 'review'),
            ...formatKeyValues([
                ['Customers', formatCount(preview.customersWithRoles.userCount)],
                ['Role assignments to be written', formatCount(preview.customersWithRoles.assignmentCount)],
            ]),
            '',
            '   These customers are not administrators but hold roles besides the Customer role,',
            '   for example to unlock B2B features. Their grants are copied and keep working. In',
            '   v4, assignRolesToUser and removeRolesFromUser accept only administrators and API',
            '   keys, so these grants cannot be changed through the Admin API after migrating.',
            '',
            ...formatTable(
                ['Role', 'Id', 'Customers'],
                roles.map(role => [role.roleCode, role.roleId, formatCount(role.holderCount)]),
            ),
        );
    }

    lines.push('', sectionHeader('Shop customers', 'expected'));
    if (channelChanges.length === 0) {
        lines.push('   No change: every customer is a member of exactly the channels they can use today.');
    } else {
        lines.push(
            ...formatKeyValues([
                ['Customers affected', formatCount(preview.customersLosingAccess)],
                ['Channel accesses removed', formatCount(totalLosing)],
                ['Channel accesses added', formatCount(totalGaining)],
            ]),
            '',
            '   This is a fix, not a loss. Before v4, the Customer role let every customer use',
            '   every channel it was assigned to, including channels they never signed up to.',
            '   From v4, a customer can use only the channels they are a member of. Their',
            '   accounts, orders and memberships are untouched.',
            '',
            '   Customers who also hold an admin role on a channel keep their access there and',
            '   are not counted.',
            '',
            ...formatTable(
                ['Channel', 'Customers losing access', 'Customers gaining access'],
                [
                    ...channelChanges.map(change => [
                        change.channelCode,
                        formatCount(change.customersLosingAccess),
                        formatCount(change.customersGainingAccess),
                    ]),
                    ['Total', formatCount(totalLosing), formatCount(totalGaining)],
                ],
            ),
            '',
            '   Losing access: the customer is not a member of the channel (a soft-deleted',
            '   customer counts as not a member). Gaining access: the customer is a member of a',
            '   channel the Customer role did not cover, usually one created programmatically.',
            '',
            '   With the default CustomerStoreLinkStrategy, a signed-in customer is linked to the',
            "   channel's store on their next request there, so access lost here comes back on",
            '   its own. It stays lost only on channels where your strategy declines the link.',
            '   If customers should keep access to such a channel, add the missing memberships',
            '   before migrating.',
        );
    }

    if (preview.customerRoleDroppedPermissions.length) {
        lines.push(
            '',
            sectionHeader('Customer role permissions', 'action needed'),
            '   v4 has no Customer role. Customers hold only Authenticated on their member',
            '   channels, so these permissions, added to the Customer role by hand, are lost:',
            ...preview.customerRoleDroppedPermissions.map(permission => `   - ${permission}`),
            '   If customers need them, grant them another way before migrating.',
        );
    }

    if (preview.rolesWithoutChannels.length) {
        const roles = [...preview.rolesWithoutChannels].sort((a, b) => a.roleCode.localeCompare(b.roleCode));
        lines.push(
            '',
            sectionHeader('Roles assigned to no channel', 'info'),
            '   These roles granted nothing before v4, so nobody loses access. They stay as roles',
            '   but have no assignments; assign them per channel if they are still needed.',
            '',
            ...formatTable(
                ['Role', 'Id', 'Holders'],
                roles.map(role => [role.roleCode, role.roleId, formatCount(role.holderCount)]),
            ),
        );
    }

    if (preview.rolesBecomingGlobal.length) {
        const roles = [...preview.rolesBecomingGlobal].sort((a, b) => a.roleCode.localeCompare(b.roleCode));
        lines.push(
            '',
            sectionHeader('Roles becoming global', 'review'),
            '   These roles are assigned to more than one channel. v4 makes them global roles,',
            '   with no owner. Every existing grant stays valid, but from v4 they can be granted',
            '   in any Store by an administrator holding their permissions there, and only',
            '   administrators with UpdateRole globally can edit them. To keep a role private to',
            '   each Store, create one role per Store after migrating.',
            '',
            ...formatTable(
                ['Role', 'Id', 'Channels'],
                roles.map(role => [role.roleCode, role.roleId, role.channelCodes.join(', ')]),
            ),
        );
    }
    if (preview.storeRolesWithGlobalOnlyPermissions.length) {
        lines.push(
            '',
            sectionHeader('Store roles with global-only permissions', 'review'),
            '   These roles become owned by the Store of their only channel, but hold permissions',
            '   which apply only globally. In the Store those permissions grant nothing. They are',
            '   kept on the role, but the role cannot be updated until they are removed.',
            '',
            ...formatTable(
                ['Role', 'Id', 'Channel', 'Global-only permissions'],
                preview.storeRolesWithGlobalOnlyPermissions.map(role => [
                    role.roleCode,
                    role.roleId,
                    role.channelCode,
                    role.permissions.join(', '),
                ]),
            ),
        );
    }
    return lines.join('\n');
}

const REPORT_WIDTH = 88;

const MAX_LISTED_USERS = 50;

/**
 * Throughput of migrateRoleAssignmentData() measured on postgres 15, from 100k to 5M rows.
 */
const BENCHMARK_ROWS_PER_SECOND = 80_000;

function formatEstimate(assignmentCount: number): string {
    const seconds = assignmentCount / BENCHMARK_ROWS_PER_SECOND;
    if (seconds < 1) {
        return 'under 1 second';
    }
    if (seconds < 90) {
        const rounded = Math.round(seconds);
        return `about ${rounded} second${rounded === 1 ? '' : 's'}`;
    }
    return `about ${Math.round(seconds / 60)} minutes`;
}

function sectionHeader(title: string, tag: string): string {
    return title + `[${tag}]`.padStart(REPORT_WIDTH - title.length);
}

/**
 * Renders label / value pairs indented by three spaces, values right-aligned in one column.
 */
function formatKeyValues(pairs: Array<[string, string]>): string[] {
    const labelWidth = Math.max(...pairs.map(([label]) => label.length));
    const valueWidth = Math.max(...pairs.map(([, value]) => value.length));
    return pairs.map(([label, value]) => `   ${label.padEnd(labelWidth)}   ${value.padStart(valueWidth)}`);
}

/**
 * Renders rows as a plain-text table, indented by three spaces. The first column is
 * left-aligned, the others right-aligned.
 */
function formatTable(headers: string[], rows: string[][]): string[] {
    const widths = headers.map((header, i) => Math.max(header.length, ...rows.map(row => row[i].length)));
    const formatRow = (row: string[]) =>
        '   ' +
        row.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join('   ');
    return [
        formatRow(headers),
        '   ' + widths.map(width => '-'.repeat(width)).join('   '),
        ...rows.map(formatRow),
    ];
}

function formatCount(count: number): string {
    return count.toLocaleString('en-US');
}

function toIdLiteral(id: string | number): string {
    return typeof id === 'number' ? String(id) : `'${id.replace(/'/g, "''")}'`;
}

function compareIds(a: string, b: string): number {
    const aNumber = Number(a);
    const bNumber = Number(b);
    return Number.isNaN(aNumber) || Number.isNaN(bNumber) ? a.localeCompare(b) : aNumber - bNumber;
}

interface CountRow {
    count: string | number;
}

interface ChannelCountRow {
    channelId: string | number;
    count: string | number;
}

function toCountMap(rows: ChannelCountRow[]): Map<string, number> {
    return new Map(rows.map(row => [String(row.channelId), Number(row.count)]));
}
