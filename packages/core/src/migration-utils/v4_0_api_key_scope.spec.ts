import { DataSource, QueryRunner } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { narrowApiKeyRoleAssignments } from './v4_0_api_key_scope';
import { migrateRoleAssignmentData, removeLegacyRoleData } from './v4_0_role_assignments';

describe('narrowApiKeyRoleAssignments()', () => {
    let dataSource: DataSource;
    let queryRunner: QueryRunner;

    beforeEach(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
        await dataSource.initialize();
        queryRunner = dataSource.createQueryRunner();
        await queryRunner.query(
            `CREATE TABLE "store" ("id" integer PRIMARY KEY AUTOINCREMENT, "code" varchar)`,
        );
        await queryRunner.query(
            `CREATE TABLE "typeorm_metadata" ("type" varchar NOT NULL, "database" varchar,
             "schema" varchar, "table" varchar, "name" varchar, "value" text)`,
        );
        await queryRunner.query(
            `CREATE TABLE "role_assignment" ("id" integer PRIMARY KEY AUTOINCREMENT,
             "userId" integer NOT NULL, "roleId" integer NOT NULL, "storeId" integer, "sellerId" integer,
             "scopeKey" varchar GENERATED ALWAYS AS
                 (coalesce(CAST("storeId" AS text), '') || ':' || coalesce(CAST("sellerId" AS text), '')) STORED,
             CONSTRAINT "IDX_ROLE_ASSIGNMENT_USER_ROLE_SCOPE" UNIQUE ("userId", "roleId", "scopeKey"))`,
        );
        await queryRunner.query(
            `CREATE TABLE "api_key" ("id" integer PRIMARY KEY AUTOINCREMENT, "userId" integer NOT NULL)`,
        );
        await queryRunner.query(
            `CREATE TABLE "api_key_channels_channel" ("apiKeyId" integer NOT NULL, "channelId" integer NOT NULL,
             PRIMARY KEY ("apiKeyId", "channelId"))`,
        );
        // Role 7 was assigned to the Channels 1 and 3. Users 10 and 11 are the Users of keys 1 and 2,
        // user 20 is an Administrator.
        await queryRunner.query(
            `CREATE TABLE "role_channels_channel" ("roleId" integer NOT NULL, "channelId" integer NOT NULL,
             PRIMARY KEY ("roleId", "channelId"))`,
        );
        await queryRunner.query(`INSERT INTO "role_channels_channel" VALUES (7, 1), (7, 3), (8, 2)`);
        await queryRunner.query(`INSERT INTO "api_key" ("id", "userId") VALUES (1, 10), (2, 11)`);
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await queryRunner.release();
        await dataSource.destroy();
    });

    async function assignments(userId: number): Promise<string[]> {
        const rows: Array<{ roleId: number; storeId: number | null }> = await queryRunner.query(
            `SELECT "roleId", "storeId" FROM "role_assignment" WHERE "userId" = ${userId}`,
        );
        return rows.map(r => `${r.roleId}@${r.storeId ?? 'global'}`).sort();
    }

    it('drops the Store assignments outside the one Channel of a key', async () => {
        await queryRunner.query(`INSERT INTO "api_key_channels_channel" VALUES (1, 2)`);
        await queryRunner.query(
            `INSERT INTO "role_assignment" ("userId", "roleId", "storeId") VALUES (10, 8, 1), (10, 8, 2), (20, 8, 1)`,
        );

        const { narrowedKeys } = await narrowApiKeyRoleAssignments(queryRunner);

        expect(await assignments(10)).toEqual(['8@2']);
        expect(await assignments(20)).toEqual(['8@1']);
        expect(narrowedKeys).toEqual([
            {
                apiKeyId: 1,
                userId: 10,
                replacedGlobalAssignments: 0,
                removedStoreAssignments: 1,
                addedStoreAssignments: 0,
            },
        ]);
    });

    it('keeps the Store assignments inside the Channels of a key with several', async () => {
        await queryRunner.query(`INSERT INTO "api_key_channels_channel" VALUES (1, 1), (1, 2)`);
        await queryRunner.query(
            `INSERT INTO "role_assignment" ("userId", "roleId", "storeId") VALUES (10, 7, 1), (10, 7, 3), (10, 8, 2)`,
        );

        const { narrowedKeys } = await narrowApiKeyRoleAssignments(queryRunner);

        expect(await assignments(10)).toEqual(['7@1', '8@2']);
        expect(narrowedKeys).toHaveLength(1);
        expect(narrowedKeys[0].removedStoreAssignments).toBe(1);
    });

    it('replaces a global assignment by the Stores where the Role was assigned and the key belonged', async () => {
        await queryRunner.query(`INSERT INTO "api_key_channels_channel" VALUES (1, 1), (1, 2)`);
        await queryRunner.query(
            `INSERT INTO "role_assignment" ("userId", "roleId", "storeId") VALUES (10, 7, NULL)`,
        );

        const { narrowedKeys } = await narrowApiKeyRoleAssignments(queryRunner);

        // Role 7 was assigned to Channels 1 and 3, and the key belonged to Channels 1 and 2
        expect(await assignments(10)).toEqual(['7@1']);
        expect(narrowedKeys[0]).toMatchObject({ replacedGlobalAssignments: 1, addedStoreAssignments: 1 });
    });

    it('refuses to replace a global assignment when the legacy table is gone', async () => {
        await queryRunner.query(`DROP TABLE "role_channels_channel"`);
        await queryRunner.query(`INSERT INTO "api_key_channels_channel" VALUES (1, 1), (1, 2)`);
        await queryRunner.query(
            `INSERT INTO "role_assignment" ("userId", "roleId", "storeId") VALUES (10, 7, NULL)`,
        );

        await expect(narrowApiKeyRoleAssignments(queryRunner)).rejects.toThrow(
            /role_channels_channel table does not exist/,
        );
        expect(await assignments(10)).toEqual(['7@global']);
    });

    it('narrows Store assignments when the legacy table is gone', async () => {
        await queryRunner.query(`DROP TABLE "role_channels_channel"`);
        await queryRunner.query(`INSERT INTO "api_key_channels_channel" VALUES (1, 1)`);
        await queryRunner.query(
            `INSERT INTO "role_assignment" ("userId", "roleId", "storeId") VALUES (10, 7, 1), (10, 7, 3)`,
        );

        await narrowApiKeyRoleAssignments(queryRunner);

        expect(await assignments(10)).toEqual(['7@1']);
    });

    it('removes every assignment of a key which belonged to no Channel', async () => {
        await queryRunner.query(
            `INSERT INTO "role_assignment" ("userId", "roleId", "storeId") VALUES (11, 7, NULL), (11, 8, 2)`,
        );

        await narrowApiKeyRoleAssignments(queryRunner);

        expect(await assignments(11)).toEqual([]);
    });

    it('is idempotent and reports nothing when the keys already match their Channels', async () => {
        await queryRunner.query(`INSERT INTO "api_key_channels_channel" VALUES (1, 1), (1, 2)`);
        await queryRunner.query(
            `INSERT INTO "role_assignment" ("userId", "roleId", "storeId") VALUES (10, 7, NULL)`,
        );
        await narrowApiKeyRoleAssignments(queryRunner);

        const second = await narrowApiKeyRoleAssignments(queryRunner);

        expect(second.narrowedKeys).toEqual([]);
        expect(await assignments(10)).toEqual(['7@1']);
    });

    it('refuses to run once the key Channel table is gone while key Users hold assignments', async () => {
        await queryRunner.query(`DROP TABLE "api_key_channels_channel"`);
        await queryRunner.query(
            `INSERT INTO "role_assignment" ("userId", "roleId", "storeId") VALUES (10, 7, NULL)`,
        );

        await expect(narrowApiKeyRoleAssignments(queryRunner)).rejects.toThrow(
            /api_key_channels_channel table does not exist/,
        );
    });

    it('does nothing once the key Channel table is gone and no key User holds assignments', async () => {
        await queryRunner.query(`DROP TABLE "api_key_channels_channel"`);
        await queryRunner.query(
            `INSERT INTO "role_assignment" ("userId", "roleId", "storeId") VALUES (20, 7, NULL)`,
        );

        expect(await narrowApiKeyRoleAssignments(queryRunner)).toEqual({ narrowedKeys: [] });
    });

    it('exempts SuperAdmin roles from narrowing so they stay global, warns the operator, and survives removeLegacyRoleData()', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await queryRunner.query(
            `CREATE TABLE "role" ("id" integer PRIMARY KEY AUTOINCREMENT,
             "createdAt" datetime NOT NULL DEFAULT (datetime('now')),
             "updatedAt" datetime NOT NULL DEFAULT (datetime('now')),
             "code" varchar NOT NULL, "description" varchar NOT NULL, "permissions" text NOT NULL,
             "ownerStoreId" integer, "ownerSellerId" integer)`,
        );
        await queryRunner.query(
            `CREATE TABLE "channel" ("id" integer PRIMARY KEY AUTOINCREMENT, "code" varchar NOT NULL)`,
        );
        await queryRunner.query(
            `CREATE TABLE "user" ("id" integer PRIMARY KEY AUTOINCREMENT, "identifier" varchar NOT NULL,
             "deletedAt" datetime)`,
        );
        await queryRunner.query(
            `CREATE TABLE "user_roles_role" ("userId" integer NOT NULL, "roleId" integer NOT NULL,
             PRIMARY KEY ("userId", "roleId"))`,
        );
        await queryRunner.query(`DROP TABLE "role_assignment"`);
        await queryRunner.query(
            `CREATE TABLE "role_assignment" ("id" integer PRIMARY KEY AUTOINCREMENT,
             "createdAt" datetime NOT NULL DEFAULT (datetime('now')),
             "updatedAt" datetime NOT NULL DEFAULT (datetime('now')),
             "userId" integer NOT NULL, "roleId" integer NOT NULL, "storeId" integer, "sellerId" integer,
             "scopeKey" varchar GENERATED ALWAYS AS
                 (coalesce(CAST("storeId" AS text), '') || ':' || coalesce(CAST("sellerId" AS text), '')) STORED,
             CONSTRAINT "IDX_ROLE_ASSIGNMENT_USER_ROLE_SCOPE" UNIQUE ("userId", "roleId", "scopeKey"))`,
        );
        await queryRunner.query(
            `INSERT INTO "channel" ("id", "code") VALUES (1, '__default_channel__'), (2, 'second')`,
        );
        await queryRunner.query(
            `INSERT INTO "store" ("id", "code") VALUES (1, '__default_channel__'), (2, 'second')`,
        );
        await queryRunner.query(
            `INSERT INTO "role" ("id", "code", "description", "permissions") VALUES
             (1, '__super_admin_role__', 'SuperAdmin', 'SuperAdmin'),
             (7, 'catalog', 'Catalog', 'Authenticated,ReadCatalog')`,
        );
        await queryRunner.query(`INSERT INTO "user" ("id", "identifier") VALUES (10, 'api-key-user')`);
        await queryRunner.query(`INSERT INTO "role_channels_channel" VALUES (1, 1), (1, 2)`);
        await queryRunner.query(`INSERT INTO "user_roles_role" VALUES (10, 1), (10, 7)`);
        // Key 1 belongs only to channel 1; it holds both SuperAdmin (role 1) and catalog (role 7).
        await queryRunner.query(`INSERT INTO "api_key_channels_channel" VALUES (1, 1)`);

        await migrateRoleAssignmentData(queryRunner);
        const { narrowedKeys } = await narrowApiKeyRoleAssignments(queryRunner);

        // Role 7 was narrowed from global + store 3 to store 1; SuperAdmin (role 1) stayed global.
        expect(await assignments(10)).toEqual(['1@global', '7@1']);
        expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('API key 1 (User 10) holds a SuperAdmin role'),
        );
        expect(narrowedKeys).toEqual([
            {
                apiKeyId: 1,
                userId: 10,
                replacedGlobalAssignments: 1,
                removedStoreAssignments: 1,
                addedStoreAssignments: 1,
            },
        ]);

        // removeLegacyRoleData() must preserve the global SuperAdmin API key grant.
        await removeLegacyRoleData(queryRunner);
        expect(await assignments(10)).toEqual(['1@global', '7@1']);
    });
});
