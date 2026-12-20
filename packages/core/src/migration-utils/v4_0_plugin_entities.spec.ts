import { Column, DataSource, Entity, PrimaryGeneratedColumn, QueryRunner } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { requireStoreRecordStores } from './v4_0_plugin_entities';

/** A StoreRecord plugin entity: its v4 `storeId` column is NOT NULL. */
@Entity()
class Shelf {
    @PrimaryGeneratedColumn() id: number;
    @Column({ type: 'varchar' }) name: string;
    @Column({ type: 'integer' }) storeId: number;
}

describe('requireStoreRecordStores()', () => {
    let dataSource: DataSource;
    let queryRunner: QueryRunner;

    beforeEach(async () => {
        dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [Shelf] });
        await dataSource.initialize();
        queryRunner = dataSource.createQueryRunner();
        // As the v4 schema migration adds it to a v3 table: nullable
        await queryRunner.query(
            `CREATE TABLE "shelf" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
                "name" varchar NOT NULL, "storeId" integer)`,
        );
    });

    afterEach(async () => {
        await queryRunner?.release();
        if (dataSource?.isInitialized) {
            await dataSource.destroy();
        }
    });

    async function storeIdIsNullable() {
        return (await queryRunner.getTable('shelf'))?.findColumnByName('storeId')?.isNullable;
    }

    it('makes the column NOT NULL once every row has a Store, and keeps the rows', async () => {
        await queryRunner.query(`INSERT INTO "shelf" ("name", "storeId") VALUES ('a', 1), ('b', 2)`);

        expect(await requireStoreRecordStores(queryRunner, Shelf)).toBe(0);

        expect(await storeIdIsNullable()).toBe(false);
        expect(await queryRunner.query(`SELECT "name", "storeId" FROM "shelf" ORDER BY "id"`)).toEqual([
            { name: 'a', storeId: 1 },
            { name: 'b', storeId: 2 },
        ]);
        // A second call has nothing to do
        expect(await requireStoreRecordStores(queryRunner, Shelf)).toBe(0);
    });

    it('keeps the column nullable while rows have no Store, and returns their number', async () => {
        await queryRunner.query(
            `INSERT INTO "shelf" ("name", "storeId") VALUES ('a', 1), ('b', NULL), ('c', NULL)`,
        );

        expect(await requireStoreRecordStores(queryRunner, Shelf)).toBe(2);

        expect(await storeIdIsNullable()).toBe(true);
    });
});
