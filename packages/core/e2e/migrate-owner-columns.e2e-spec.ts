/* eslint-disable @typescript-eslint/no-non-null-assertion */
/**
 * Tests the v4.0 schema change for the owner columns on an existing table: `facet` rolled back to
 * its v3.8 shape, without `ownerStoreId`, `ownerSellerId` and the generated `ownerScopeKey`, which
 * is built from them. The generated migration must add the owner columns before the scope key,
 * and its `down()` must drop the scope key before the owner columns.
 *
 * The migration SQL is produced with `logSchemaChanges()`, which `generateMigration()` writes to
 * the migration file, so this works on every driver the e2e suite runs on.
 */
import { TransactionalConnection } from '@vendure/core';
import { logSchemaChanges } from '@vendure/core/dist/migrate';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

const OWNER_COLUMNS = ['ownerStoreId', 'ownerSellerId', 'ownerScopeKey'];

describe('v4.0 owner columns migration of an existing table', () => {
    const { server } = createTestEnvironment(testConfig());
    let rawConnection: DataSource;
    let queryRunner: QueryRunner;
    let isSqlite: boolean;
    let isMysql: boolean;

    /**
     * SQLite rebuilds a table to change a column, which would cascade-delete the rows that refer
     * to it, such as the values of a Facet. Migrations run with the foreign keys off on SQLite, so
     * this does the same.
     */
    const withoutSqliteForeignKeys = async (work: () => Promise<void>) => {
        if (isSqlite) {
            await queryRunner.query('PRAGMA foreign_keys = OFF');
        }
        try {
            await work();
        } finally {
            if (isSqlite) {
                await queryRunner.query('PRAGMA foreign_keys = ON');
            }
        }
    };

    const facetColumns = async () =>
        ((await queryRunner.getTable('facet'))?.columns ?? []).map(column => column.name);

    const facetRows = async () =>
        (
            await queryRunner.query(
                `SELECT ${rawConnection.driver.escape('code')} AS ${rawConnection.driver.escape('code')}
                 FROM ${rawConnection.driver.escape('facet')}`,
            )
        )
            .map((row: { code: string }) => row.code)
            .sort();

    /** Removes the owner columns of `facet`, with their check, indexes and foreign keys. */
    async function rollFacetBackToV38() {
        await withoutSqliteForeignKeys(async () => {
            let table = (await queryRunner.getTable('facet'))!;
            if (isMysql) {
                // TypeORM does not read check constraints on MySQL and MariaDB
                const [{ version }] = await queryRunner.query('SELECT VERSION() AS `version`');
                const drop = /mariadb/i.test(String(version)) ? 'DROP CONSTRAINT' : 'DROP CHECK';
                const checks: Array<{ name: string }> = await queryRunner.query(
                    'SELECT `CONSTRAINT_NAME` AS `name` FROM `INFORMATION_SCHEMA`.`TABLE_CONSTRAINTS` ' +
                        "WHERE `TABLE_SCHEMA` = DATABASE() AND `TABLE_NAME` = 'facet' AND `CONSTRAINT_TYPE` = 'CHECK'",
                );
                for (const check of checks) {
                    await queryRunner.query(`ALTER TABLE \`facet\` ${drop} \`${check.name}\``);
                }
            } else {
                for (const check of table.checks.filter(c => c.expression?.includes('ownerStoreId'))) {
                    await queryRunner.dropCheckConstraint(table, check);
                }
            }
            table = (await queryRunner.getTable('facet'))!;
            // The foreign keys first: MySQL keeps the index which a foreign key uses
            for (const fk of table.foreignKeys.filter(f =>
                f.columnNames.some(c => OWNER_COLUMNS.includes(c)),
            )) {
                await queryRunner.dropForeignKey(table, fk);
            }
            table = (await queryRunner.getTable('facet'))!;
            for (const index of table.indices.filter(i =>
                i.columnNames.some(c => OWNER_COLUMNS.includes(c)),
            )) {
                await queryRunner.dropIndex(table, index);
            }
            for (const unique of table.uniques.filter(u =>
                u.columnNames.some(c => OWNER_COLUMNS.includes(c)),
            )) {
                await queryRunner.dropUniqueConstraint(table, unique);
            }
            // The scope key first: it is built from the owner columns
            for (const column of ['ownerScopeKey', 'ownerStoreId', 'ownerSellerId']) {
                await queryRunner.dropColumn('facet', column);
            }
        });
    }

    async function runQueries(queries: Array<{ query: string; parameters?: any[] }>) {
        await withoutSqliteForeignKeys(async () => {
            for (const q of queries) {
                await queryRunner.query(q.query, q.parameters);
            }
        });
    }

    let codesBefore: string[];

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        rawConnection = server.app.get(TransactionalConnection).rawConnection;
        queryRunner = rawConnection.createQueryRunner();
        isSqlite = ['sqlite', 'sqljs', 'better-sqlite3'].includes(rawConnection.options.type);
        isMysql = ['mysql', 'mariadb'].includes(rawConnection.options.type);
        codesBefore = await facetRows();
        await rollFacetBackToV38();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await queryRunner?.release();
        await server.destroy();
    });

    it('the rolled-back facet table has no owner columns', async () => {
        const columns = await facetColumns();
        expect(columns).toContain('code');
        expect(columns.filter(c => OWNER_COLUMNS.includes(c))).toEqual([]);
        expect(codesBefore.length).toBeGreaterThan(0);
    });

    // A query which adds or drops a column of facet: its index in the list, by column
    const positions = (queries: Array<{ query: string }>, kind: 'ADD' | 'DROP') => {
        const found: Record<string, number> = {};
        queries.forEach((q, index) => {
            if (!/\bfacet\b/.test(q.query.replace(/[`"]/g, ' ')) || !q.query.includes(kind)) {
                return;
            }
            for (const column of OWNER_COLUMNS) {
                if (new RegExp(`${kind}\\s+(COLUMN\\s+)?[\`"]${column}[\`"]`).test(q.query)) {
                    found[column] ??= index;
                }
            }
        });
        return found;
    };

    it('the generated migration runs, adding the owner columns before the scope key', async () => {
        const log = await logSchemaChanges(rawConnection);
        if (!isSqlite) {
            // SQLite rebuilds the table in one go; the others add the columns one by one
            const added = positions(log.upQueries, 'ADD');
            expect(Object.keys(added).sort()).toEqual([...OWNER_COLUMNS].sort());
            expect(added.ownerScopeKey).toBeGreaterThan(added.ownerStoreId);
            expect(added.ownerScopeKey).toBeGreaterThan(added.ownerSellerId);
        }

        await runQueries(log.upQueries);

        expect(await facetColumns()).toEqual(expect.arrayContaining(OWNER_COLUMNS));
        expect(await facetRows()).toEqual(codesBefore);
        const after = await logSchemaChanges(rawConnection);
        expect(after.upQueries.map(q => q.query)).toEqual([]);
    });

    it('its down() runs, dropping the scope key before the owner columns', async () => {
        await rollFacetBackToV38();
        const log = await logSchemaChanges(rawConnection);
        await runQueries(log.upQueries);
        // generateMigration() writes the down queries in reverse
        const down = [...log.downQueries].reverse();
        if (!isSqlite) {
            const dropped = positions(down, 'DROP');
            expect(Object.keys(dropped).sort()).toEqual([...OWNER_COLUMNS].sort());
            expect(dropped.ownerScopeKey).toBeLessThan(dropped.ownerStoreId);
            expect(dropped.ownerScopeKey).toBeLessThan(dropped.ownerSellerId);
        }

        await runQueries(down);

        expect((await facetColumns()).filter(c => OWNER_COLUMNS.includes(c))).toEqual([]);
        expect(await facetRows()).toEqual(codesBefore);

        // And up again, so that the database matches the entities
        await runQueries((await logSchemaChanges(rawConnection)).upQueries);
        expect((await logSchemaChanges(rawConnection)).upQueries.map(q => q.query)).toEqual([]);
    });
});
