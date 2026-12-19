import { describe, expect, it } from 'vitest';

import { filterEntityIdColumnStatements, UuidIdColumn } from './v4_0_entity_id_foreign_keys';

const filter = (statements: string[], columns: UuidIdColumn[]) =>
    filterEntityIdColumnStatements(statements, s => s, columns);

const taxZone = (tablePath = 'order'): UuidIdColumn => ({
    tablePath,
    column: 'taxZoneId',
    isPrimary: false,
    converted: true,
});

const itemColumns: UuidIdColumn[] = [
    { tablePath: 'item', column: 'variantId', isPrimary: true, converted: true },
    { tablePath: 'item', column: 'id', isPrimary: false, converted: false },
];

describe('filterEntityIdColumnStatements()', () => {
    // The statements TypeORM's PostgreSQL query runner writes for the type change of each column
    describe('PostgreSQL', () => {
        const foreignKey =
            'ALTER TABLE "order" ADD CONSTRAINT "FK_1" FOREIGN KEY ("taxZoneId") REFERENCES "zone"("id") ON DELETE SET NULL ON UPDATE NO ACTION';
        const index = 'CREATE INDEX "IDX_1" ON "order" ("taxZoneId") ';

        it('leaves out the drop and re-add of a converted column, and keeps the index and foreign key', () => {
            const result = filter(
                [
                    'ALTER TABLE "order" DROP COLUMN "taxZoneId"',
                    'ALTER TABLE "order" ADD "taxZoneId" uuid',
                    index,
                    foreignKey,
                ],
                [taxZone()],
            );

            expect(result.kept).toEqual([index, foreignKey]);
            expect(result.removed).toEqual([
                'ALTER TABLE "order" DROP COLUMN "taxZoneId"',
                'ALTER TABLE "order" ADD "taxZoneId" uuid',
            ]);
            expect(result.unmatched).toEqual([]);
        });

        it('leaves out the primary key statements around a column of a composite primary key', () => {
            const before = 'ALTER TABLE "other" ADD "name" character varying NOT NULL';
            const statements = [
                before,
                'ALTER TABLE "item" DROP CONSTRAINT "PK_full"',
                'ALTER TABLE "item" ADD CONSTRAINT "PK_short" PRIMARY KEY ("code")',
                'DROP INDEX "public"."IDX_variant"',
                'ALTER TABLE "item" DROP COLUMN "variantId"',
                'ALTER TABLE "item" ADD "variantId" uuid NOT NULL',
                'ALTER TABLE "item" DROP CONSTRAINT "PK_short"',
                'ALTER TABLE "item" ADD CONSTRAINT "PK_full" PRIMARY KEY ("code", "variantId")',
                'CREATE INDEX "IDX_variant" ON "item" ("variantId") ',
            ];

            const result = filter(statements, itemColumns);

            expect(result.kept).toEqual([
                before,
                'DROP INDEX "public"."IDX_variant"',
                'CREATE INDEX "IDX_variant" ON "item" ("variantId") ',
            ]);
            expect(result.removed).toHaveLength(6);
            expect(result.unmatched).toEqual([]);
        });

        it('keeps primary key statements which are not next to the drop and re-add', () => {
            const unrelated = [
                'ALTER TABLE "item" DROP CONSTRAINT "PK_other"',
                'ALTER TABLE "item" ADD CONSTRAINT "PK_other2" PRIMARY KEY ("code")',
            ];
            const result = filter(
                [
                    ...unrelated,
                    'ALTER TABLE "order" ADD "note" character varying',
                    'ALTER TABLE "item" DROP COLUMN "variantId"',
                    'ALTER TABLE "item" ADD "variantId" uuid NOT NULL',
                ],
                itemColumns,
            );

            expect(result.kept).toEqual([...unrelated, 'ALTER TABLE "order" ADD "note" character varying']);
        });

        it('matches the table with its entity prefix and schema', () => {
            const statements = [
                'ALTER TABLE "shop"."vdr_order" DROP COLUMN "taxZoneId"',
                'ALTER TABLE "shop"."vdr_order" ADD "taxZoneId" uuid',
            ];

            expect(filter(statements, [taxZone('shop.vdr_order')]).kept).toEqual([]);
            expect(filter(statements, [taxZone('vdr_order')]).kept).toEqual([]);
            expect(filter(statements, [taxZone('other.vdr_order')]).kept).toEqual(statements);
            expect(filter(statements, [taxZone('order')]).kept).toEqual(statements);
        });

        it('returns the drop and re-add of an id column which the helper does not convert as unmatched', () => {
            const statements = [
                'ALTER TABLE "item" DROP COLUMN "id"',
                'ALTER TABLE "item" ADD "id" uuid NOT NULL DEFAULT uuid_generate_v4()',
            ];

            const result = filter(statements, itemColumns);

            expect(result.kept).toEqual(statements);
            expect(result.removed).toEqual([]);
            expect(result.unmatched).toEqual(['ALTER TABLE "item" DROP COLUMN "id"']);
        });

        it('leaves the drop and re-add of other columns as they are', () => {
            const statements = [
                'ALTER TABLE "order" DROP COLUMN "code"',
                'ALTER TABLE "order" ADD "code" character varying(64) NOT NULL',
                'ALTER TABLE "order" DROP COLUMN "taxZoneId"',
                'ALTER TABLE "order" ADD "note" uuid',
            ];

            const result = filter(statements, [taxZone()]);

            expect(result.kept).toEqual(statements);
            expect(result.unmatched).toEqual([]);
        });
    });

    // The statements TypeORM's MySQL query runner writes on MariaDB 10.7+
    describe('MariaDB', () => {
        it('leaves out the drop and re-add and the primary key statements around them', () => {
            const foreignKey =
                'ALTER TABLE `order` ADD CONSTRAINT `FK_1` FOREIGN KEY (`taxZoneId`) REFERENCES `zone`(`id`) ON DELETE SET NULL ON UPDATE NO ACTION';
            const statements = [
                'ALTER TABLE `order` DROP COLUMN `taxZoneId`',
                'ALTER TABLE `order` ADD `taxZoneId` uuid NULL',
                'ALTER TABLE `item` DROP PRIMARY KEY',
                'ALTER TABLE `item` ADD PRIMARY KEY (`code`)',
                'ALTER TABLE `item` DROP COLUMN `variantId`',
                'ALTER TABLE `item` ADD `variantId` uuid NOT NULL',
                'ALTER TABLE `item` DROP PRIMARY KEY',
                'ALTER TABLE `item` ADD PRIMARY KEY (`code`, `variantId`)',
                foreignKey,
            ];

            const result = filter(statements, [taxZone(), ...itemColumns]);

            expect(result.kept).toEqual([foreignKey]);
            expect(result.removed).toHaveLength(8);
            expect(result.unmatched).toEqual([]);
        });

        it('returns the drop of an unconverted id column as unmatched', () => {
            const statements = [
                'ALTER TABLE `item` DROP COLUMN `id`',
                'ALTER TABLE `item` ADD `id` uuid NOT NULL',
            ];

            expect(filter(statements, itemColumns)).toEqual({
                kept: statements,
                removed: [],
                unmatched: ['ALTER TABLE `item` DROP COLUMN `id`'],
            });
        });
    });

    it('changes nothing without uuid id columns', () => {
        const statements = [
            'ALTER TABLE "order" DROP COLUMN "taxZoneId"',
            'ALTER TABLE "order" ADD "taxZoneId" uuid',
        ];

        expect(filter(statements, [])).toEqual({ kept: statements, removed: [], unmatched: [] });
    });
});
