import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    CUSTOMER_ROLE_CODE,
    DEFAULT_APIKEY_HEADER_KEY,
    DEFAULT_CHANNEL_CODE,
    DEFAULT_CHANNEL_TOKEN_KEY,
    ROLE_EDITOR_ROLE_CODE,
    SUPER_ADMIN_ROLE_CODE,
} from '@vendure/common/lib/shared-constants';
import { ConfigService, TransactionalConnection } from '@vendure/core';
import { createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN, SimpleGraphQLClient } from '@vendure/testing';
import path from 'path';
import { QueryRunner, Table } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';
import {
    assertRoleAssignmentDataMigrated,
    DefaultChannelAssignments,
    ensureRoleAssignmentDataMigrated,
    migrateRoleAssignmentData,
    removeLegacyRoleData,
} from '../src/migration-utils/v4_0_role_assignments';
import { previewRoleAssignmentMigration } from '../src/migration-utils/v4_0_role_assignments_preview';

import { DEFAULT, LoadedFixture, loadFixture, v3ChannelFixtures } from './fixtures/v3-channels';
import { graphql } from './graphql/graphql-admin';
import { graphql as graphqlShop } from './graphql/graphql-shop';
import {
    createAdministratorDocument,
    createChannelDocument,
    createRoleDocument,
    MeDocument,
} from './graphql/shared-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { storeScope } from './utils/role-scope';

/**
 * Permissions per user (keyed by identifier, or `api-key`) and per channel code, as the
 * API reports them.
 */
type PermissionSnapshot = Record<string, Record<string, string[]>>;

// TODO: Remove this test file (and the migration helper it tests) once v4.0 has been stable
// for a while.
//
// There is no pre-v4 schema to start from, so the legacy tables are rebuilt from the
// grants created through the v4 API: user_roles_role and role_channels_channel get the
// rows a v3 instance would have held for the same grants, and role_assignment is emptied.
// The oracle is the API: every user must have the same permissions after the migration as
// before it, which the helper's own check cannot show. That holds with
// defaultChannelAssignments: 'store', which this suite migrates with. The default, 'global', is
// covered by the v3 fixtures suite below.
describe("migrateRoleAssignmentData() with defaultChannelAssignments: 'store'", () => {
    const options = { defaultChannelAssignments: 'store' } as const;
    const config = testConfig();
    config.authOptions.tokenMethod = ['bearer', 'api-key'];
    const { server, adminClient, shopClient } = createTestEnvironment(config);
    const adminApiUrl = `http://localhost:${config.apiOptions.port}/${String(config.apiOptions.adminApiPath)}`;

    const ADMINS = {
        orders: 'orders@test.com',
        ordersAndCatalog: 'orders-and-catalog@test.com',
        roleCrud: 'role-crud@test.com',
    };
    // Not part of the permission snapshots: a v3 server revokes its Role between the two
    // migration steps.
    const REVOKED_ON_V3 = 'revoked-on-v3@test.com';
    const ADDED_ON_V4 = 'added-on-v4@test.com';

    let queryRunner: QueryRunner;
    let esc: (name: string) => string;
    let channelB: { id: string; token: string };
    let apiKey: string;
    let ordersRoleId: string;
    let customerEmails: string[];
    let triplesBefore: string[];
    let triplesAfter: string[];
    let permissionsBefore: PermissionSnapshot;
    let legacyRowCounts: { userRoles: number; roleChannels: number };

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 2,
        });
        const rawConnection = server.app.get(TransactionalConnection).rawConnection;
        queryRunner = rawConnection.createQueryRunner();
        esc = (name: string) => rawConnection.driver.escape(name);
        await adminClient.asSuperAdmin();

        channelB = await createChannel('channel-b');
        const channelC = await createChannel('channel-c');

        // A v3 Role held its permissions on the same Channels for every holder, so each
        // Role is granted on the same Channels to everyone who holds it.
        const ordersRole = await createRole('orders', [Permission.ReadOrder, Permission.UpdateOrder]);
        ordersRoleId = ordersRole.id;
        const catalogRole = await createRole('catalog', [Permission.ReadCatalog, Permission.UpdateCatalog]);
        const roleCrudRole = await createRole('role-crud', [
            Permission.CreateRole,
            Permission.ReadRole,
            Permission.UpdateRole,
            Permission.DeleteRole,
        ]);
        const ordersGrants = [
            { roleId: ordersRole.id, scope: storeScope('T_1') },
            { roleId: ordersRole.id, scope: storeScope(channelB.id) },
        ];
        const catalogGrants = [{ roleId: catalogRole.id, scope: storeScope(channelC.id) }];
        await createAdministrator(ADMINS.orders, ordersGrants);
        await createAdministrator(ADMINS.ordersAndCatalog, [...ordersGrants, ...catalogGrants]);
        await createAdministrator(ADMINS.roleCrud, [{ roleId: roleCrudRole.id, scope: storeScope('T_1') }]);
        await createAdministrator(REVOKED_ON_V3, ordersGrants);

        // An API key can only be used on the channels it was created on
        adminClient.setChannelToken(channelC.token);
        const { createApiKey } = await adminClient.query(createApiKeyDocument, {
            input: {
                roleAssignments: catalogGrants,
                translations: [{ languageCode: LanguageCode.en, name: 'Catalog key' }],
            },
        });
        apiKey = createApiKey.apiKey;
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

        // Both customers are members of the default channel; the second also joins
        // channel-b with an authenticated request there.
        const { customers } = await adminClient.query(getCustomerEmailsDocument);
        customerEmails = customers.items.map(c => c.emailAddress);
        await shopClient.asUserWithCredentials(customerEmails[1], 'test');
        shopClient.setChannelToken(channelB.token);
        await shopClient.query(shopMeDocument);
        shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);

        triplesBefore = await getTriples();
        permissionsBefore = await snapshotPermissions();
        legacyRowCounts = await createLegacyTables(queryRunner);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        if (queryRunner?.isReleased === false) {
            await queryRunner.release();
        }
        await server.destroy();
    });

    async function createChannel(code: string) {
        const { createChannel: channel } = await adminClient.query(createChannelDocument, {
            input: {
                code,
                token: `${code}-token`,
                defaultLanguageCode: LanguageCode.en,
                defaultCurrencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            },
        });
        if (!('token' in channel)) {
            throw new Error(`Could not create channel ${code}`);
        }
        return channel;
    }

    async function createRole(code: string, permissions: Permission[]) {
        const { createRole: role } = await adminClient.query(createRoleDocument, {
            input: { code, description: code, permissions },
        });
        return role;
    }

    async function createAdministrator(
        emailAddress: string,
        roleAssignments: Array<{ roleId: string; scope: ReturnType<typeof storeScope> }>,
    ) {
        await adminClient.query(createAdministratorDocument, {
            input: { firstName: 'Test', lastName: 'Admin', emailAddress, password: 'test', roleAssignments },
        });
    }

    const getTriples = () => getAssignmentTriples(queryRunner);
    const countRows = (tableName: string) => countTableRows(queryRunner, tableName);
    const getRoleOwners = () => getRoleOwnerStores(queryRunner);

    /**
     * Signs in as every administrator, the API key and every customer and reads their
     * permissions per channel. The session cache is cleared first, so that every read
     * resolves the permissions from the database.
     */
    async function snapshotPermissions(): Promise<PermissionSnapshot> {
        await server.app.get(ConfigService).authOptions.sessionCacheStrategy.clear?.();
        const snapshot: PermissionSnapshot = {};
        for (const identifier of ['superadmin', ...Object.values(ADMINS)]) {
            if (identifier === 'superadmin') {
                await adminClient.asSuperAdmin();
            } else {
                await adminClient.asUserWithCredentials(identifier, 'test');
            }
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { me } = await adminClient.query(MeDocument);
            snapshot[identifier] = byChannel(me?.channels ?? []);
        }
        snapshot['api-key'] = await probeApiKeyPermissions();
        for (const emailAddress of customerEmails) {
            await shopClient.asUserWithCredentials(emailAddress, 'test');
            shopClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { me } = await shopClient.query(shopMeDocument);
            snapshot[emailAddress] = byChannel(me?.channels ?? []);
        }
        await adminClient.asSuperAdmin();
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        return snapshot;
    }

    /**
     * The Admin API `me` query requires an Administrator, so the API key's permissions are
     * probed instead: on every channel, which of a ReadCatalog and a ReadOrder query it may run.
     */
    async function probeApiKeyPermissions(): Promise<Record<string, string[]>> {
        const channels: Array<{ code: string; token: string }> = await queryRunner.query(
            `SELECT ${esc('code')}, ${esc('token')} FROM ${esc('channel')}`,
        );
        const probes = [
            { permission: Permission.ReadCatalog, query: '{ products { totalItems } }' },
            { permission: Permission.ReadOrder, query: '{ orders { totalItems } }' },
        ];
        const result: Record<string, string[]> = {};
        for (const channel of channels) {
            const allowed: string[] = [];
            for (const probe of probes) {
                const response = await fetch(adminApiUrl, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        [DEFAULT_APIKEY_HEADER_KEY]: apiKey,
                        [DEFAULT_CHANNEL_TOKEN_KEY]: channel.token,
                    },
                    body: JSON.stringify({ query: probe.query }),
                });
                const { errors } = (await response.json()) as { errors?: unknown[] };
                if (!errors) {
                    allowed.push(probe.permission);
                }
            }
            if (allowed.length) {
                result[channel.code] = allowed;
            }
        }
        return result;
    }

    function byChannel(channels: ReadonlyArray<{ code: string; permissions: readonly string[] }>) {
        return Object.fromEntries(channels.map(c => [c.code, [...c.permissions].sort()]));
    }

    it('fixture: every administrator, the API key and every customer has permissions', () => {
        const orderPermissions = [Permission.Authenticated, Permission.ReadOrder, Permission.UpdateOrder];
        expect(permissionsBefore[ADMINS.orders]).toEqual({
            [DEFAULT_CHANNEL_CODE]: orderPermissions,
            'channel-b': orderPermissions,
        });
        expect(Object.keys(permissionsBefore[ADMINS.ordersAndCatalog]).sort()).toEqual([
            DEFAULT_CHANNEL_CODE,
            'channel-b',
            'channel-c',
        ]);
        expect(permissionsBefore['api-key']).toEqual({
            'channel-c': [Permission.ReadCatalog],
        });
        expect(permissionsBefore[customerEmails[0]]).toEqual({
            [DEFAULT_CHANNEL_CODE]: [Permission.Authenticated],
        });
        expect(permissionsBefore[customerEmails[1]]).toEqual({
            [DEFAULT_CHANNEL_CODE]: [Permission.Authenticated],
            'channel-b': [Permission.Authenticated],
        });
    });

    it('refuses to start before the migration', async () => {
        await expect(assertRoleAssignmentDataMigrated(queryRunner)).rejects.toThrow(
            'The pre-v4 user_roles_role table still holds role grants',
        );
        await expect(ensureRoleAssignmentDataMigrated(queryRunner, { synchronize: false })).rejects.toThrow(
            'The pre-v4 user_roles_role table still holds role grants',
        );
    });

    it('previewRoleAssignmentMigration lists the administrators with grants on the default channel', async () => {
        expect(
            (await previewRoleAssignmentMigration(queryRunner)).defaultChannelGrants
                .defaultChannelAssignments,
        ).toBe('global');

        const preview = await previewRoleAssignmentMigration(queryRunner, options);

        expect(preview.migration.assignmentCount).toBe(triplesBefore.length);
        expect(preview.administrators.superAdminCount).toBe(1);
        expect(preview.defaultChannelGrants.defaultChannelAssignments).toBe('store');
        expect(preview.defaultChannelGrants.users.map(u => [u.identifier, u.roleCodes])).toEqual(
            [
                [ADMINS.orders, ['orders']],
                [ADMINS.ordersAndCatalog, ['orders']],
                [REVOKED_ON_V3, ['orders']],
                [ADMINS.roleCrud, ['role-crud']],
            ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        );
        expect(preview.rolesBecomingGlobal.map(r => r.roleCode)).toEqual(['orders']);
    });

    it('administrators have no permissions before the migration', async () => {
        const permissions = await snapshotPermissions();
        expect(permissions.superadmin).toEqual({});
        expect(permissions[ADMINS.orders]).toEqual({});
        expect(permissions['api-key']).toEqual({});
    });

    it('migrateRoleAssignmentData copies the grants and leaves the legacy tables untouched', async () => {
        const insertedCount = await migrateRoleAssignmentData(queryRunner, options);

        expect(insertedCount).toBe(triplesBefore.length);
        expect(await getTriples()).toEqual(triplesBefore);
        expect(await countRows('user_roles_role')).toBe(legacyRowCounts.userRoles);
        expect(await countRows('role_channels_channel')).toBe(legacyRowCounts.roleChannels);
        expect((await queryRunner.getTable('user_roles_role'))?.foreignKeys).toHaveLength(2);
        expect((await queryRunner.getTable('role_channels_channel'))?.foreignKeys).toHaveLength(2);
    });

    it("makes a Role on one non-default channel owned by that channel's Store, and every other Role global", async () => {
        expect(await getRoleOwners()).toEqual({
            [SUPER_ADMIN_ROLE_CODE]: GLOBAL,
            [ROLE_EDITOR_ROLE_CODE]: GLOBAL,
            [CUSTOMER_ROLE_CODE]: GLOBAL,
            // on the default channel and channel-b: global
            orders: GLOBAL,
            // on channel-c only: private to its Store
            catalog: 'channel-c',
            // on the default channel only: global
            'role-crud': GLOBAL,
        });
    });

    describe('while v3 and v4 servers run side by side', () => {
        it('starts with the same permissions as before for every administrator, the API key and every customer', async () => {
            await expect(assertRoleAssignmentDataMigrated(queryRunner)).resolves.toBeUndefined();
            expect(await snapshotPermissions()).toEqual(permissionsBefore);
        });

        it('changes role assignments on v4', async () => {
            // SQLite stores createdAt with second precision. A row written in the second of
            // the copy would count as copied.
            await new Promise(resolve => setTimeout(resolve, 1100));

            // The same Channels as the other holders of the orders role, so that the legacy
            // tables can express it in the synchronize test below
            await createAdministrator(ADDED_ON_V4, [
                { roleId: ordersRoleId, scope: storeScope('T_1') },
                { roleId: ordersRoleId, scope: storeScope(channelB.id) },
            ]);

            expect(await getTriples()).toContain(`${ADDED_ON_V4} / orders / ${DEFAULT_CHANNEL_CODE}`);
        });

        it('refuses to assign the legacy Customer role on v4', async () => {
            const [customerRole]: Array<{ id: string | number }> = await queryRunner.query(
                `SELECT ${esc('id')} FROM ${esc('role')} WHERE ${esc('code')} = '${CUSTOMER_ROLE_CODE}'`,
            );

            await assertThrowsWithMessage(
                () =>
                    adminClient.query(createAdministratorDocument, {
                        input: {
                            firstName: 'Test',
                            lastName: 'Admin',
                            emailAddress: 'customer-role@test.com',
                            password: 'test',
                            roleAssignments: [{ roleId: `T_${customerRole.id}`, scope: storeScope('T_1') }],
                        },
                    }),
                'The pre-v4 Customer role cannot be assigned',
            )();
        });
    });

    it('removeLegacyRoleData deletes the grants revoked on v3, keeps those added on v4 and drops the legacy tables', async () => {
        // On a v3 server: the orders role is revoked
        await queryRunner.query(
            `DELETE FROM ${esc('user_roles_role')} WHERE ${esc('userId')} IN (
                 SELECT ${esc('id')} FROM ${esc('user')} WHERE ${esc('identifier')} = '${REVOKED_ON_V3}'
             )`,
        );
        triplesAfter = [
            ...triplesBefore.filter(t => !t.startsWith(`${REVOKED_ON_V3} /`)),
            `${ADDED_ON_V4} / orders / ${DEFAULT_CHANNEL_CODE}`,
            `${ADDED_ON_V4} / orders / channel-b`,
        ].sort();

        await removeLegacyRoleData(queryRunner);

        expect(await getTriples()).toEqual(triplesAfter);
        expect(await queryRunner.hasTable('user_roles_role')).toBe(false);
        expect(await queryRunner.hasTable('role_assignment_migration')).toBe(false);
    });

    it('every administrator, the API key and every customer has the same permissions as before', async () => {
        expect(await snapshotPermissions()).toEqual(permissionsBefore);
    });

    it('customers hold Authenticated on their member channels only, without role assignments', async () => {
        const permissions = await snapshotPermissions();
        expect(permissions[customerEmails[0]]).toEqual({
            [DEFAULT_CHANNEL_CODE]: [Permission.Authenticated],
        });
        expect(permissions[customerEmails[1]]).toEqual({
            [DEFAULT_CHANNEL_CODE]: [Permission.Authenticated],
            'channel-b': [Permission.Authenticated],
        });
        const triples = await getTriples();
        expect(triples.filter(t => customerEmails.some(email => t.startsWith(`${email} /`)))).toEqual([]);
        expect(triples.filter(t => t.includes(`/ ${CUSTOMER_ROLE_CODE} /`))).toEqual([]);
    });

    it('SuperAdmin holds one global row and is SuperAdmin on channels created afterwards', async () => {
        expect((await getTriples()).filter(t => t.includes(`/ ${SUPER_ADMIN_ROLE_CODE} /`))).toEqual([
            `superadmin / ${SUPER_ADMIN_ROLE_CODE} / ${GLOBAL}`,
        ]);

        await createChannel('channel-d');
        const { me } = await adminClient.query(MeDocument);
        const channelD = me?.channels.find(c => c.code === 'channel-d');
        expect(channelD?.permissions).toContain(Permission.SuperAdmin);
    });

    // The default Channel's grants become grants in its Store, so the Role CRUD holder keeps
    // those permissions there. A Role created in the default Channel is global, which needs
    // CreateRole globally.
    it('RoleEditor is granted to nobody and former Role CRUD holders keep those permissions in their Store', async () => {
        expect((await getTriples()).filter(t => t.includes(`/ ${ROLE_EDITOR_ROLE_CODE} /`))).toEqual([]);

        await adminClient.asUserWithCredentials(ADMINS.roleCrud, 'test');
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const { me } = await adminClient.query(MeDocument);
        const defaultChannel = me?.channels.find(c => c.code === DEFAULT_CHANNEL_CODE);
        expect(defaultChannel?.permissions).toEqual(
            expect.arrayContaining([Permission.CreateRole, Permission.UpdateRole, Permission.DeleteRole]),
        );
        await assertThrowsWithMessage(
            () =>
                adminClient.query(createRoleDocument, {
                    input: { code: 'global-from-store-admin', description: '', permissions: [] },
                }),
            'Active user does not have sufficient permissions',
        )();

        adminClient.setChannelToken(channelB.token);
        await assertThrowsWithMessage(
            () =>
                adminClient.query(createRoleDocument, {
                    input: { code: 'not-on-channel-b', description: '', permissions: [] },
                }),
            'You are not currently authorized to perform this action',
        )();

        await adminClient.asSuperAdmin();
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    });

    it('is idempotent', async () => {
        expect(await migrateRoleAssignmentData(queryRunner, options)).toBe(0);
        await removeLegacyRoleData(queryRunner);
        expect(await getTriples()).toEqual(triplesAfter);
    });

    it('drops the legacy tables and the Customer role', async () => {
        expect(await queryRunner.hasTable('user_roles_role')).toBe(false);
        expect(await queryRunner.hasTable('role_channels_channel')).toBe(false);
        const customerRoles: unknown[] = await queryRunner.query(
            `SELECT 1 FROM ${esc('role')} WHERE ${esc('code')} = '${CUSTOMER_ROLE_CODE}'`,
        );
        expect(customerRoles).toEqual([]);
        await expect(assertRoleAssignmentDataMigrated(queryRunner)).resolves.toBeUndefined();
    });

    // With synchronize enabled there is no migration to call the helper from, so Vendure
    // migrates on startup instead, with the default option: the grants on the default Channel
    // become global.
    it('migrates on startup when synchronize is enabled, with the default option', async () => {
        const triplesInStores = await getTriples();
        await createLegacyTables(queryRunner);

        expect(await ensureRoleAssignmentDataMigrated(queryRunner, { synchronize: true })).toBe(true);

        const defaultStore = ` / ${DEFAULT_CHANNEL_CODE}`;
        expect(await getTriples()).toEqual(
            triplesInStores
                .map(t => (t.endsWith(defaultStore) ? t.slice(0, -defaultStore.length) + ` / ${GLOBAL}` : t))
                .sort(),
        );
        // Widened from the default Channel and channel-b to every Store
        const permissions = await snapshotPermissions();
        expect(permissions[ADMINS.orders]['channel-c']).toEqual([
            Permission.Authenticated,
            Permission.ReadOrder,
            Permission.UpdateOrder,
        ]);
        // A Role on channel-c only is unaffected
        expect(permissions['api-key']).toEqual(permissionsBefore['api-key']);
        expect((await getRoleOwners()).catalog).toBe('channel-c');
        expect((await getRoleOwners()).orders).toBe(GLOBAL);
        await expect(assertRoleAssignmentDataMigrated(queryRunner)).resolves.toBeUndefined();
    });

    it('changes role assignments once the migration has finished', async () => {
        await createAdministrator('after-upgrade@test.com', [
            { roleId: ordersRoleId, scope: storeScope('T_1') },
        ]);

        expect(await getTriples()).toContain(`after-upgrade@test.com / orders / ${DEFAULT_CHANNEL_CODE}`);
    });
});

/**
 * The orders each Administrator can see, per Channel code: the sorted order codes, or
 * {@link FORBIDDEN} where the Administrator may not read orders.
 */
type OrderVisibility = Record<string, Record<string, string[] | typeof FORBIDDEN>>;

const FORBIDDEN = 'forbidden';

// The partial migration rehearsal of the v3 multi-channel fixtures: before migrating, each
// Administrator's visible orders per Channel are recorded; after migrating, the visible orders
// per Store (the Store of a Channel has its id and token) must be the same with
// defaultChannelAssignments: 'store'. With the default, 'global', the Administrators with grants
// on the default Channel are widened to every Store on purpose, and see there what a SuperAdmin
// sees.
describe('migrateRoleAssignmentData() on the v3 fixtures: which orders each role can see', () => {
    const config = testConfig();

    describe.each(v3ChannelFixtures)('$name', fixture => {
        let loaded: LoadedFixture;
        let queryRunner: QueryRunner;
        let before: OrderVisibility;
        let superAdminView: Record<string, string[] | typeof FORBIDDEN>;
        const admins = fixture.admins ?? [];

        beforeAll(async () => {
            loaded = await loadFixture(fixture, config);
            queryRunner = loaded.server.app.get(TransactionalConnection).rawConnection.createQueryRunner();
            before = await snapshotVisibleOrders(
                loaded,
                admins.map(a => a.name),
            );
            superAdminView = (await snapshotVisibleOrders(loaded, ['superadmin'])).superadmin;
        }, TEST_SETUP_TIMEOUT_MS);

        afterAll(async () => {
            if (queryRunner?.isReleased === false) {
                await queryRunner.release();
            }
            await loaded?.server.destroy();
        });

        async function migrate(defaultChannelAssignments?: DefaultChannelAssignments) {
            await createLegacyTables(queryRunner);
            await migrateRoleAssignmentData(
                queryRunner,
                defaultChannelAssignments ? { defaultChannelAssignments } : undefined,
            );
            await removeLegacyRoleData(queryRunner);
        }

        it('fixture: some administrator sees orders', () => {
            const seen = Object.values(before).flatMap(view => Object.values(view));
            expect(seen.some(orders => orders !== FORBIDDEN && orders.length > 0)).toBe(true);
        });

        it("with defaultChannelAssignments: 'store', every administrator sees the same orders in each Store", async () => {
            const triples = await getAssignmentTriples(queryRunner);
            await migrate('store');

            expect(await getAssignmentTriples(queryRunner)).toEqual(triples);
            expect(
                await snapshotVisibleOrders(
                    loaded,
                    admins.map(a => a.name),
                ),
            ).toEqual(before);
        });

        it("by default (defaultChannelAssignments: 'global'), the administrators of the default channel are widened to every Store", async () => {
            // The previous test left the Store assignments of the fixture in place
            await migrate();

            const expected: OrderVisibility = Object.fromEntries(
                admins.map(admin => [
                    admin.name,
                    admin.channels.includes(DEFAULT) && admin.permissions.includes(Permission.ReadOrder)
                        ? superAdminView
                        : before[admin.name],
                ]),
            );
            const after = await snapshotVisibleOrders(
                loaded,
                admins.map(a => a.name),
            );
            expect(after).toEqual(expected);
            for (const admin of admins) {
                const scopes = (await getAssignmentTriples(queryRunner))
                    .filter(t => t.startsWith(`${admin.name}@example.com /`))
                    .map(t => t.split(' / ')[2]);
                expect(scopes.includes(GLOBAL)).toBe(admin.channels.includes(DEFAULT));
            }
        });
    });
});

/**
 * Signs in as each Administrator of the fixture (or the SuperAdmin) and reads the orders it can
 * see with the token of every Channel of the fixture. The session cache is cleared first, so that
 * the permissions are resolved from the database.
 */
async function snapshotVisibleOrders(loaded: LoadedFixture, names: string[]): Promise<OrderVisibility> {
    const { adminClient, server } = loaded;
    await server.app.get(ConfigService).authOptions.sessionCacheStrategy.clear?.();
    const result: OrderVisibility = {};
    for (const name of names) {
        if (name === 'superadmin') {
            await adminClient.asSuperAdmin();
        } else {
            await adminClient.asUserWithCredentials(`${name}@example.com`, 'test');
        }
        result[name] = {};
        for (const [code, { token }] of Object.entries(loaded.channels)) {
            result[name][code] = await readVisibleOrders(adminClient, token);
        }
    }
    await adminClient.asSuperAdmin();
    adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    return result;
}

async function readVisibleOrders(
    adminClient: SimpleGraphQLClient,
    token: string,
): Promise<string[] | typeof FORBIDDEN> {
    adminClient.setChannelToken(token);
    try {
        const { orders } = await adminClient.query(getVisibleOrdersDocument);
        return orders.items.map(o => o.code).sort();
    } catch (e: unknown) {
        if (e instanceof Error && e.message.includes('You are not currently authorized')) {
            return FORBIDDEN;
        }
        throw e;
    } finally {
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    }
}

const getVisibleOrdersDocument = graphql(`
    query GetVisibleOrdersForMigration {
        orders(options: { take: 100 }) {
            items {
                code
            }
        }
    }
`);

/** How the helpers below name the scope of a global assignment or Role. */
const GLOBAL = 'global';

/**
 * The role_assignment rows as `identifier / role code / scope`, sorted. The scope is the code of
 * the Store, which is the code of its Channel, or {@link GLOBAL}.
 */
async function getAssignmentTriples(queryRunner: QueryRunner): Promise<string[]> {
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

async function countTableRows(queryRunner: QueryRunner, tableName: string): Promise<number> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const rows: Array<{ count: string | number }> = await queryRunner.query(
        `SELECT COUNT(*) AS ${esc('count')} FROM ${esc(tableName)}`,
    );
    return Number(rows[0].count);
}

/** The owner of every Role, by code: the code of the owning Store, or {@link GLOBAL}. */
async function getRoleOwnerStores(queryRunner: QueryRunner): Promise<Record<string, string>> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const rows: Array<{ code: string; storeCode: string | null; ownerSellerId: unknown }> =
        await queryRunner.query(
            `SELECT r.${esc('code')} AS ${esc('code')}, s.${esc('code')} AS ${esc('storeCode')},
                    r.${esc('ownerSellerId')} AS ${esc('ownerSellerId')}
             FROM ${esc('role')} r
             LEFT JOIN ${esc('store')} s ON s.${esc('id')} = r.${esc('ownerStoreId')}`,
        );
    return Object.fromEntries(
        rows.map(row => [row.code, row.ownerSellerId != null ? 'seller' : (row.storeCode ?? GLOBAL)]),
    );
}

/**
 * Rebuilds the pre-v4 join tables from the current role_assignment rows, the way a v3
 * instance stored the same grants: each user's Roles in user_roles_role, each Role's
 * Channels (the Channels of the Stores it is assigned in) in role_channels_channel, the
 * SuperAdmin and Customer roles on every Channel and every customer holding the Customer role.
 * Then empties role_assignment and clears the owner of every Role, which v3 did not have.
 * Only Store assignments, and the global SuperAdmin assignments, can be expressed this way.
 */
async function createLegacyTables(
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

const createApiKeyDocument = graphql(`
    mutation CreateApiKeyForMigration($input: CreateApiKeyInput!) {
        createApiKey(input: $input) {
            apiKey
            entityId
        }
    }
`);

const getCustomerEmailsDocument = graphql(`
    query GetCustomerEmailsForMigration {
        customers(options: { sort: { id: ASC } }) {
            items {
                emailAddress
            }
        }
    }
`);

const shopMeDocument = graphqlShop(`
    query ShopMeForMigration {
        me {
            identifier
            channels {
                code
                permissions
            }
        }
    }
`);
