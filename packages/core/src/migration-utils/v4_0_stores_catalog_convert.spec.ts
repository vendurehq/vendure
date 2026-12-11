import { QueryRunner, TableColumn } from 'typeorm';
import { describe, expect, it } from 'vitest';

import { holdsNoValue } from './v4_0_stores_catalog_convert';

/** A QueryRunner whose table has the given columns, on the given driver. */
function queryRunner(type: string, columns: Array<Partial<TableColumn>>): QueryRunner {
    return {
        connection: {
            options: { type },
            driver: { escape: (name: string) => `"${name}"` },
        },
        getTable: () => Promise.resolve({ columns }),
    } as unknown as QueryRunner;
}

const holds = (type: string, column: Partial<TableColumn>) =>
    holdsNoValue(queryRunner(type, [{ name: 'customFieldsNote', ...column }]), 'product_store', 'r');

describe('holdsNoValue()', () => {
    it('compares a column with a literal default', async () => {
        expect(await holds('postgres', { type: 'character varying', default: "'none'" })).toBe(
            `((r."customFieldsNote" IS NULL OR r."customFieldsNote" = 'none'))`,
        );
        expect(await holds('sqlite', { type: 'integer', default: '0' })).toBe(
            `((r."customFieldsNote" IS NULL OR r."customFieldsNote" = 0))`,
        );
        expect(await holds('postgres', { type: 'boolean', default: 'false' })).toBe(
            `((r."customFieldsNote" IS NULL OR r."customFieldsNote" = false))`,
        );
        expect(await holds('postgres', { type: 'character varying', default: "'it''s'" })).toBe(
            `((r."customFieldsNote" IS NULL OR r."customFieldsNote" = 'it''s'))`,
        );
    });

    it('compares a json column as text, as Postgres has no = for json', async () => {
        expect(await holds('postgres', { type: 'json', default: "'{}'" })).toBe(
            `((r."customFieldsNote" IS NULL OR CAST(r."customFieldsNote" AS TEXT) = CAST('{}' AS TEXT)))`,
        );
        expect(await holds('aurora-mysql', { type: 'json', default: "'[]'" })).toBe(
            `((r."customFieldsNote" IS NULL OR CAST(r."customFieldsNote" AS CHAR) = CAST('[]' AS CHAR)))`,
        );
    });

    // On MySQL, TypeORM quotes the raw default without escaping it
    it('does not compare a default which is not a plain literal', async () => {
        for (const value of [
            "'it's'",
            "'_utf8mb4\\'[]\\''",
            'now()',
            'CURRENT_TIMESTAMP',
            'NULL',
            // A backslash escapes the closing quote in MySQL, and '' is not an escaped quote there
            "'a\\'",
            "'it''s'",
        ]) {
            expect(await holds('mysql', { type: 'varchar', default: value })).toBe(
                `(r."customFieldsNote" IS NULL)`,
            );
        }
    });

    it('needs an enabled row, and ignores the key columns', async () => {
        const runner = queryRunner('postgres', [
            { name: 'id' },
            { name: 'storeId' },
            { name: 'enabled', default: 'true' },
        ]);
        expect(await holdsNoValue(runner, 'product_store', 'r')).toBe(`(r."enabled" = TRUE)`);
    });
});
