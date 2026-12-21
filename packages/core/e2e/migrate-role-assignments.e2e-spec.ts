import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    CUSTOMER_ROLE_CODE,
    DEFAULT_APIKEY_HEADER_KEY,
    DEFAULT_SALES_CHANNEL_TOKEN_KEY,
    ROLE_EDITOR_ROLE_CODE,
    SUPER_ADMIN_ROLE_CODE,
} from '@vendure/common/lib/shared-constants';
import type { DefaultChannelAssignments } from '@vendure/common/lib/upgrade-steps';
import { ConfigService, TransactionalConnection } from '@vendure/core';
import { V3_DEFAULT_CHANNEL_CODE } from '@vendure/core/dist/migration-utils/v3-channels';
import {
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_SALES_CHANNEL_TOKEN,
    probeVisibleOrders,
} from '@vendure/testing';
import path from 'path';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { narrowApiKeyRoleAssignments } from '../src/migration-utils/v4_0_api_key_scope';
import { checkV4DataMigrations } from '../src/migration-utils/v4_0_data_migration_checks';
import {
    assertRoleAssignmentDataMigrated,
    migrateRoleAssignmentData,
    removeLegacyRoleData,
} from '../src/migration-utils/v4_0_role_assignments';
import { previewRoleAssignmentMigration } from '../src/migration-utils/v4_0_role_assignments_preview';

import {
    DEFAULT,
    FixtureDefinition,
    LoadedFixture,
    loadFixture,
    v3ChannelFixtures,
} from './fixtures/v3-channels';
import {
    createFixtureAdministratorDocument as createAdministratorDocument,
    createFixtureRoleDocument as createRoleDocument,
    getFixtureMeScopesDocument,
} from './fixtures/v3-channels/fixture-definitions';
import {
    withV3ChannelTables,
    writeV3ChannelOfStore,
    writeV3DefaultChannel,
} from './fixtures/v3-channels/v3-channel-tables';
import { graphql } from './graphql/graphql-admin';
import { graphql as graphqlShop } from './graphql/graphql-shop';
import { fixturePlan } from './migration-rehearsal/rehearsal-suite';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import {
    countTableRows,
    createLegacyTables,
    getAssignmentTriples,
    GLOBAL,
} from './utils/role-assignments-v3';
import { storeScope } from './utils/role-scope';

/**
 * Permissions per user (keyed by identifier, or `api-key`) and per channel code, as the
 * API reports them.
 */
type PermissionSnapshot = Record<string, Record<string, string[]>>;

/** The `scopes` of a `CurrentUser` */
type Scopes = {
    readonly global: readonly string[];
    readonly stores: ReadonlyArray<{ readonly storeId: string; readonly permissions: readonly string[] }>;
};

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
    // The v3 `channel` table, which the legacy role tables and the API key probe read
    const config = withV3ChannelTables(testConfig());
    config.authOptions.tokenMethod = ['bearer', 'api-key'];
    const { server, adminClient, shopClient } = createTestEnvironment(config);
    const adminApiUrl = () =>
        `http://localhost:${config.apiOptions.port}/${String(config.apiOptions.adminApiPath)}`;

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
        await writeV3DefaultChannel(server);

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
        adminClient.setSalesChannelToken(channelC.token);
        const { createApiKey } = await adminClient.query(createApiKeyDocument, {
            input: {
                roleAssignments: catalogGrants,
                translations: [{ languageCode: LanguageCode.en, name: 'Catalog key' }],
            },
        });
        apiKey = createApiKey.apiKey;
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

        // Both customers are members of the default channel; the second also joins
        // channel-b with an authenticated request there.
        const { customers } = await adminClient.query(getCustomerEmailsDocument);
        customerEmails = customers.items.map(c => c.emailAddress);
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        await shopClient.asUserWithCredentials(customerEmails[1], 'test');
        shopClient.setSalesChannelToken(channelB.token);
        await shopClient.query(shopMeDocument);
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);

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

    /** A Store, created in a global context, and the row of its Channel in the v3 `channel` table */
    async function createChannel(code: string) {
        const previousToken = adminClient.getSalesChannelToken();
        adminClient.setSalesChannelToken(null);
        try {
            const { storeId, token } = await createStore(adminClient, {
                code,
                token: `${code}-token`,
                defaultLanguageCode: LanguageCode.en,
                currencyCode: CurrencyCode.GBP,
                pricesIncludeTax: true,
                defaultShippingZoneId: 'T_1',
                defaultTaxZoneId: 'T_1',
            });
            await writeV3ChannelOfStore(queryRunner.manager, storeId, { sellerId: 'T_1' });
            return { id: storeId, token, code };
        } finally {
            adminClient.setSalesChannelToken(previousToken);
        }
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
        adminClient.setSalesChannelToken(null);
        for (const identifier of ['superadmin', ...Object.values(ADMINS)]) {
            if (identifier === 'superadmin') {
                await adminClient.asSuperAdmin();
            } else {
                await adminClient.asUserWithCredentials(identifier, 'test');
            }
            const { me } = await adminClient.query(getFixtureMeScopesDocument);
            snapshot[identifier] = await byChannel(me?.scopes);
        }
        snapshot['api-key'] = await probeApiKeyPermissions();
        for (const emailAddress of customerEmails) {
            await shopClient.asUserWithCredentials(emailAddress, 'test');
            shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
            const { me } = await shopClient.query(shopMeDocument);
            snapshot[emailAddress] = await byChannel(me?.scopes);
        }
        await adminClient.asSuperAdmin();
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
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
                const response = await fetch(adminApiUrl(), {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        [DEFAULT_APIKEY_HEADER_KEY]: apiKey,
                        [DEFAULT_SALES_CHANNEL_TOKEN_KEY]: channel.token,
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

    /**
     * The permissions of a user in each Store, keyed by the code of the Store, which is its
     * Channel's code: the global ones and those of the Store. Stores where the user holds nothing
     * are left out, as v3 left out the Channels where the user held no Role.
     */
    async function byChannel(scopes: Scopes | undefined): Promise<Record<string, string[]>> {
        const stores: Array<{ id: string | number; code: string }> = await queryRunner.query(
            `SELECT ${esc('id')}, ${esc('code')} FROM ${esc('store')}`,
        );
        const result: Record<string, string[]> = {};
        for (const store of stores) {
            const permissions = new Set(scopes?.global ?? []);
            scopes?.stores
                .filter(s => String(s.storeId).replace(/^T_/, '') === String(store.id))
                .forEach(s => s.permissions.forEach(p => permissions.add(p)));
            if (permissions.size) {
                result[store.code] = [...permissions].sort();
            }
        }
        return result;
    }

    it('fixture: every administrator, the API key and every customer has permissions', () => {
        const orderPermissions = [Permission.Authenticated, Permission.ReadOrder, Permission.UpdateOrder];
        expect(permissionsBefore[ADMINS.orders]).toEqual({
            [V3_DEFAULT_CHANNEL_CODE]: orderPermissions,
            'channel-b': orderPermissions,
        });
        expect(Object.keys(permissionsBefore[ADMINS.ordersAndCatalog]).sort()).toEqual([
            V3_DEFAULT_CHANNEL_CODE,
            'channel-b',
            'channel-c',
        ]);
        expect(permissionsBefore['api-key']).toEqual({
            'channel-c': [Permission.ReadCatalog],
        });
        expect(permissionsBefore[customerEmails[0]]).toEqual({
            [V3_DEFAULT_CHANNEL_CODE]: [Permission.Authenticated],
        });
        expect(permissionsBefore[customerEmails[1]]).toEqual({
            [V3_DEFAULT_CHANNEL_CODE]: [Permission.Authenticated],
            'channel-b': [Permission.Authenticated],
        });
    });

    it('refuses to start before the migration', async () => {
        await expect(assertRoleAssignmentDataMigrated(queryRunner)).rejects.toThrow(
            'The pre-v4 user_roles_role table still holds role grants',
        );
        await expect(checkV4DataMigrations(queryRunner, { checks: ['role-assignments'] })).resolves.toEqual([
            {
                check: 'role-assignments',
                severity: 'refusal',
                message: expect.stringContaining('The pre-v4 user_roles_role table still holds role grants'),
            },
        ]);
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
            // tables can express it in the test of the default option below
            await createAdministrator(ADDED_ON_V4, [
                { roleId: ordersRoleId, scope: storeScope('T_1') },
                { roleId: ordersRoleId, scope: storeScope(channelB.id) },
            ]);

            expect(await getTriples()).toContain(`${ADDED_ON_V4} / orders / ${V3_DEFAULT_CHANNEL_CODE}`);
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
            `${ADDED_ON_V4} / orders / ${V3_DEFAULT_CHANNEL_CODE}`,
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
            [V3_DEFAULT_CHANNEL_CODE]: [Permission.Authenticated],
        });
        expect(permissions[customerEmails[1]]).toEqual({
            [V3_DEFAULT_CHANNEL_CODE]: [Permission.Authenticated],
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
        const { me } = await adminClient.query(getFixtureMeScopesDocument);
        expect((await byChannel(me?.scopes))['channel-d']).toContain(Permission.SuperAdmin);
    });

    // The default Channel's grants become grants in its Store, so the Role CRUD holder keeps
    // those permissions in Store 1 (creating Store-1-owned roles only, never global roles) and
    // cannot act on other Stores.
    it('RoleEditor is granted to nobody and former Role CRUD holders keep those permissions in their Store', async () => {
        expect((await getTriples()).filter(t => t.includes(`/ ${ROLE_EDITOR_ROLE_CODE} /`))).toEqual([]);

        await adminClient.asUserWithCredentials(ADMINS.roleCrud, 'test');
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        const { me } = await adminClient.query(getFixtureMeScopesDocument);
        expect((await byChannel(me?.scopes))[V3_DEFAULT_CHANNEL_CODE]).toEqual(
            expect.arrayContaining([Permission.CreateRole, Permission.UpdateRole, Permission.DeleteRole]),
        );
        const { createRole: createdStoreRole } = await adminClient.query(createRoleDocument, {
            input: { code: 'store-from-store-admin', description: '', permissions: [] },
        });
        expect((await getRoleOwners())['store-from-store-admin']).toBe(V3_DEFAULT_CHANNEL_CODE);
        await adminClient.query(deleteRoleDocument, { id: createdStoreRole.id });

        await assertThrowsWithMessage(
            () =>
                adminClient.query(createRoleDocument, {
                    input: {
                        code: 'global-from-store-admin',
                        description: '',
                        permissions: [Permission.ReadCountry],
                    },
                }),
            'These permissions do not apply to a role owned by a Store',
        )();

        adminClient.setSalesChannelToken(channelB.token);
        await assertThrowsWithMessage(
            () =>
                adminClient.query(createRoleDocument, {
                    input: { code: 'not-on-channel-b', description: '', permissions: [] },
                }),
            'You are not currently authorized to perform this action',
        )();

        await adminClient.asSuperAdmin();
        adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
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

    // With the default option, the grants on the default Channel become global
    it('migrates with the default option, as the generated migration calls it', async () => {
        const triplesInStores = await getTriples();
        await createLegacyTables(queryRunner);

        await migrateRoleAssignmentData(queryRunner);
        await narrowApiKeyRoleAssignments(queryRunner);
        await removeLegacyRoleData(queryRunner);

        const defaultStore = ` / ${V3_DEFAULT_CHANNEL_CODE}`;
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

        expect(await getTriples()).toContain(`after-upgrade@test.com / orders / ${V3_DEFAULT_CHANNEL_CODE}`);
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
            before = await snapshotVisibleOrders(loaded, fixture);
            superAdminView = before.superadmin;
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
            expect(await snapshotVisibleOrders(loaded, fixture)).toEqual(before);
        });

        it("by default (defaultChannelAssignments: 'global'), the administrators of the default channel are widened to every Store", async () => {
            // The previous test left the Store assignments of the fixture in place
            await migrate();

            const expected: OrderVisibility = Object.fromEntries([
                ['superadmin', superAdminView],
                ...admins.map(admin => [
                    admin.name,
                    admin.channels.includes(DEFAULT) && admin.permissions.includes(Permission.ReadOrder)
                        ? superAdminView
                        : before[admin.name],
                ]),
            ]);
            const after = await snapshotVisibleOrders(loaded, fixture);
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
 * The orders which the SuperAdmin (as `superadmin`) and each Administrator of the fixture can see
 * with the token of every Channel of the fixture: the `visibleOrders` probe of the migration
 * rehearsal, keyed by Administrator name. The session cache is cleared first, so that the
 * permissions are resolved from the database.
 */
async function snapshotVisibleOrders(
    loaded: LoadedFixture,
    fixture: FixtureDefinition,
): Promise<OrderVisibility> {
    await loaded.server.app.get(ConfigService).authOptions.sessionCacheStrategy.clear?.();
    const seen = await probeVisibleOrders(loaded.adminClient, {
        ...fixturePlan(fixture, loaded),
        apiKeys: {},
    });
    loaded.adminClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
    return Object.fromEntries(
        Object.entries(seen).map(([actor, view]) => [actor.replace(/^admin:/, ''), view]),
    );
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

const deleteRoleDocument = graphql(`
    mutation DeleteRoleForMigration($id: ID!) {
        deleteRole(id: $id) {
            result
            message
        }
    }
`);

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
            scopes {
                global
                stores {
                    storeId
                    permissions
                }
            }
        }
    }
`);
