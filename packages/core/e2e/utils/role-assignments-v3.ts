import { CUSTOMER_ROLE_CODE, SUPER_ADMIN_ROLE_CODE } from '@vendure/common/lib/shared-constants';
import { QueryRunner, Table } from 'typeorm';

/** How the helpers below name the scope of a global assignment or Role. */
export const GLOBAL = 'global';

/**
 * The role_assignment rows as `identifier / role code / scope`, sorted. The scope is the code of
 * the Store, which is the code of its Channel, or {@link GLOBAL}.
 */
export async function getAssignmentTriples(queryRunner: QueryRunner): Promise<string[]> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const rows: Array<{ identifier: string; roleCode: string; storeCode: string | null }> =
        await queryRunner.query(
            `SELECT u.${esc('identifier')} AS ${esc('identifier')}, r.${esc('code')} AS ${esc('roleCode')},
                    s.${esc('code')} AS ${esc('storeCode')}
             FROM ${esc('role_assignment')} ra
             INNER JOIN ${esc('user')} u ON u.${esc('id')} = ra.${esc('userId')}
             INNER JOIN ${esc('role')} r ON r.${esc('id')} = ra.${esc('roleId')}
             LEFT JOIN ${esc('store')} s ON s.${esc('id')} = ra.${esc('storeId')}`,
        );
    return rows.map(row => `${row.identifier} / ${row.roleCode} / ${row.storeCode ?? GLOBAL}`).sort();
}

export async function countTableRows(queryRunner: QueryRunner, tableName: string): Promise<number> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const rows: Array<{ count: string | number }> = await queryRunner.query(
        `SELECT COUNT(*) AS ${esc('count')} FROM ${esc(tableName)}`,
    );
    return Number(rows[0].count);
}

/**
 * Rebuilds the pre-v4 join tables from the current role_assignment rows, the way a v3
 * instance stored the same grants: each user's Roles in user_roles_role, each Role's
 * Channels (the Channels of the Stores it is assigned in) in role_channels_channel, the
 * SuperAdmin and Customer roles on every Channel and every customer holding the Customer role.
 * Then empties role_assignment and clears the owner of every Role, which v3 did not have.
 * Only Store assignments, and the global SuperAdmin assignments, can be expressed this way.
 */
export async function createLegacyTables(
    queryRunner: QueryRunner,
): Promise<{ userRoles: number; roleChannels: number }> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    await queryRunner.query(
        `UPDATE ${esc('role')} SET ${esc('ownerStoreId')} = NULL, ${esc('ownerSellerId')} = NULL`,
    );
    const customerRoles: unknown[] = await queryRunner.query(
        `SELECT 1 FROM ${esc('role')} WHERE ${esc('code')} = '${CUSTOMER_ROLE_CODE}'`,
    );
    if (!customerRoles.length) {
        await queryRunner.query(
            `INSERT INTO ${esc('role')} (${esc('createdAt')}, ${esc('updatedAt')}, ${esc('code')}, ${esc('description')}, ${esc('permissions')})
             VALUES (CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, '${CUSTOMER_ROLE_CODE}', 'Customer', 'Authenticated')`,
        );
    }
    const idType = (await queryRunner.getTable('user'))?.findColumnByName('id')?.type;
    if (!idType) {
        throw new Error('Could not inspect the id column of the user table');
    }
    const joinTable = (name: string, left: string, right: string) =>
        new Table({
            name,
            columns: [
                { name: `${left}Id`, type: idType, isPrimary: true },
                { name: `${right}Id`, type: idType, isPrimary: true },
            ],
            foreignKeys: [left, right].map(entity => ({
                columnNames: [`${entity}Id`],
                referencedTableName: entity,
                referencedColumnNames: ['id'],
                onDelete: 'CASCADE',
            })),
        });
    await queryRunner.createTable(joinTable('user_roles_role', 'user', 'role'));
    await queryRunner.createTable(joinTable('role_channels_channel', 'role', 'channel'));
    // The Channels of the API keys, which v3 kept in a join table of its own and the schema sync
    // leaves in place. The Channels of a key were those of its grants.
    if (!(await queryRunner.hasTable('api_key_channels_channel'))) {
        await queryRunner.createTable(
            new Table({
                name: 'api_key_channels_channel',
                columns: [
                    { name: 'apiKeyId', type: idType, isPrimary: true },
                    { name: 'channelId', type: idType, isPrimary: true },
                ],
            }),
        );
    }
    await queryRunner.query(`DELETE FROM ${esc('api_key_channels_channel')}`);
    await queryRunner.query(
        `INSERT INTO ${esc('api_key_channels_channel')} (${esc('apiKeyId')}, ${esc('channelId')})
         SELECT DISTINCT ak.${esc('id')}, ra.${esc('storeId')}
         FROM ${esc('api_key')} ak
         INNER JOIN ${esc('role_assignment')} ra ON ra.${esc('userId')} = ak.${esc('userId')}
         WHERE ra.${esc('storeId')} IS NOT NULL`,
    );
    // The Channel memberships of Customers, which the preview reads. A v4 schema links Customers
    // to Stores instead, and the Store of a Channel has the Channel's id
    if (!(await queryRunner.hasTable('customer_channels_channel'))) {
        await queryRunner.createTable(joinTable('customer_channels_channel', 'customer', 'channel'));
        await queryRunner.query(
            `INSERT INTO ${esc('customer_channels_channel')} (${esc('customerId')}, ${esc('channelId')})
             SELECT ${esc('customerId')}, ${esc('storeId')} FROM ${esc('customer_store')}`,
        );
    }

    await queryRunner.query(
        `INSERT INTO ${esc('user_roles_role')} (${esc('userId')}, ${esc('roleId')})
         SELECT DISTINCT ${esc('userId')}, ${esc('roleId')} FROM ${esc('role_assignment')}`,
    );
    await queryRunner.query(
        `INSERT INTO ${esc('user_roles_role')} (${esc('userId')}, ${esc('roleId')})
         SELECT cu.${esc('userId')}, r.${esc('id')}
         FROM ${esc('customer')} cu
         CROSS JOIN ${esc('role')} r
         WHERE r.${esc('code')} = '${CUSTOMER_ROLE_CODE}'
         AND cu.${esc('userId')} IS NOT NULL AND cu.${esc('deletedAt')} IS NULL`,
    );
    // The Store of a Channel has the Channel's id
    await queryRunner.query(
        `INSERT INTO ${esc('role_channels_channel')} (${esc('roleId')}, ${esc('channelId')})
         SELECT DISTINCT ra.${esc('roleId')}, ra.${esc('storeId')}
         FROM ${esc('role_assignment')} ra
         INNER JOIN ${esc('role')} r ON r.${esc('id')} = ra.${esc('roleId')}
         WHERE r.${esc('code')} <> '${SUPER_ADMIN_ROLE_CODE}' AND ra.${esc('storeId')} IS NOT NULL`,
    );
    await queryRunner.query(
        `INSERT INTO ${esc('role_channels_channel')} (${esc('roleId')}, ${esc('channelId')})
         SELECT r.${esc('id')}, c.${esc('id')}
         FROM ${esc('role')} r
         CROSS JOIN ${esc('channel')} c
         WHERE r.${esc('code')} IN ('${SUPER_ADMIN_ROLE_CODE}', '${CUSTOMER_ROLE_CODE}')`,
    );

    // A grant the legacy tables cannot express (a Role held in different Stores by different
    // users, or held globally) would surface as a confusing verification failure later on.
    const crossProduct: Array<{ count: string | number }> = await queryRunner.query(
        `SELECT COUNT(*) AS ${esc('count')}
         FROM ${esc('user_roles_role')} ur
         INNER JOIN ${esc('role_channels_channel')} rc ON rc.${esc('roleId')} = ur.${esc('roleId')}
         INNER JOIN ${esc('role')} r ON r.${esc('id')} = ur.${esc('roleId')}
         WHERE r.${esc('code')} NOT IN ('${SUPER_ADMIN_ROLE_CODE}', '${CUSTOMER_ROLE_CODE}')`,
    );
    const superAdminRows = (await getAssignmentTriples(queryRunner)).filter(t =>
        t.includes(`/ ${SUPER_ADMIN_ROLE_CODE} /`),
    );
    if (
        Number(crossProduct[0].count) !==
        (await countTableRows(queryRunner, 'role_assignment')) - superAdminRows.length
    ) {
        throw new Error('The role assignment fixture cannot be expressed in the legacy tables');
    }

    await queryRunner.query(`DELETE FROM ${esc('role_assignment')}`);
    return {
        userRoles: await countTableRows(queryRunner, 'user_roles_role'),
        roleChannels: await countTableRows(queryRunner, 'role_channels_channel'),
    };
}
