import { DataSource, QueryRunner } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrateSessionActiveScope } from './v4_0_session_active_scope';

describe('migrateSessionActiveScope()', () => {
    let dataSource: DataSource;
    let queryRunner: QueryRunner;

    beforeEach(async () => {
        dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
        await dataSource.initialize();
        queryRunner = dataSource.createQueryRunner();
        await queryRunner.query(
            `CREATE TABLE "store" ("id" integer PRIMARY KEY, "defaultMarketId" integer,
             "defaultSalesChannelId" integer)`,
        );
        await queryRunner.query(
            `CREATE TABLE "session" ("id" integer PRIMARY KEY, "activeChannelId" integer,
             "activeStoreId" integer, "activeMarketId" integer, "activeSalesChannelId" integer)`,
        );
        await queryRunner.query(`INSERT INTO "store" VALUES (1, 11, 21), (2, 12, 22)`);
        // Session 3 has no active Channel, session 4 a Channel without a Store, and session 5
        // already has an active Store.
        await queryRunner.query(
            `INSERT INTO "session" VALUES (1, 1, NULL, NULL, NULL), (2, 2, NULL, NULL, NULL),
             (3, NULL, NULL, NULL, NULL), (4, 9, NULL, NULL, NULL), (5, 1, 2, 12, 22)`,
        );
    });

    afterEach(async () => {
        await queryRunner.release();
        await dataSource.destroy();
    });

    async function scopes(): Promise<string[]> {
        const rows: Array<Record<string, number | null>> = await queryRunner.query(
            `SELECT "id", "activeStoreId", "activeMarketId", "activeSalesChannelId" FROM "session" ORDER BY "id"`,
        );
        return rows.map(
            r =>
                `${r.id}: ${r.activeStoreId ?? '-'}/${r.activeMarketId ?? '-'}/${r.activeSalesChannelId ?? '-'}`,
        );
    }

    it("sets each session's Store from its Channel, with the Store's default Market and SalesChannel", async () => {
        expect(await migrateSessionActiveScope(queryRunner)).toEqual({ updated: 2 });
        expect(await scopes()).toEqual(['1: 1/11/21', '2: 2/12/22', '3: -/-/-', '4: -/-/-', '5: 2/12/22']);
    });

    it('is idempotent', async () => {
        await migrateSessionActiveScope(queryRunner);
        expect(await migrateSessionActiveScope(queryRunner)).toEqual({ updated: 0 });
    });

    it('does nothing before the columns are added', async () => {
        await queryRunner.query(`ALTER TABLE "session" DROP COLUMN "activeMarketId"`);
        expect(await migrateSessionActiveScope(queryRunner)).toEqual({ updated: 0 });
    });
});
