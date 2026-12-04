import { ensureConfigLoaded } from '@vendure/core';
import { QueryRunner, Table } from 'typeorm';
import { beforeAll, describe, expect, it } from 'vitest';

import { V4_UPGRADE_LAYOUT_1 } from '../layouts/layout-1';

import { isUniqueViolation } from './pre-backfill-state';
import {
    assertBackfillSchema,
    assertPreBackfillSupported,
    isDeadlock,
    mysqlHasWindowFunctions,
} from './v4_0_order_pricing_backfill';
import { BackfillTables, isUuidPrimaryKey } from './v4_0_order_pricing_backfill_tables';

const TABLE_PATHS: Record<string, string> = {
    Order: 'order',
    OrderLine: 'order_line',
    ShippingLine: 'shipping_line',
    Surcharge: 'surcharge',
    CancellationLine: 'order_line_reference',
    OrderHistoryEntry: 'history_entry',
    OrderModification: 'order_modification',
    OrderModificationLine: 'order_line_reference',
    V4StagedSurcharge: 'v4_staged_surcharge',
};

/** A query runner whose metadata has every column the tests ask for, named as its property. */
function fakeQueryRunner(tables: Map<string, string[]>, hasStateTable = true): QueryRunner {
    const metadata = (name: string) => ({
        name,
        tablePath: TABLE_PATHS[name],
        primaryColumns: [{ type: 'int', generationStrategy: 'increment' }],
        findColumnWithPropertyName: (property: string) => ({ databaseName: property }),
        findRelationWithPropertyPath: () => undefined,
    });
    return {
        connection: {
            options: { type: 'postgres' },
            getMetadata: metadata,
            driver: { buildTableName: (name: string) => name, escape: (name: string) => `"${name}"` },
        },
        query: async () => [{ version: '3.45.0' }],
        getTable: async (path: string) =>
            tables.has(path)
                ? ({
                      findColumnByName: (name: string) => tables.get(path)?.includes(name),
                  } as unknown as Table)
                : undefined,
        hasTable: async (path: string) => path !== 'v4_upgrade_state' || hasStateTable,
    } as unknown as QueryRunner;
}

const ENTITY_TABLES: Record<string, string> = {
    Order: 'order',
    OrderLine: 'order_line',
    ShippingLine: 'shipping_line',
    Surcharge: 'surcharge',
    OrderLineReference: 'order_line_reference',
};

/** A 3.9 database after the migration that adds layout 1. */
function layoutTables(without: string[] = []) {
    const tables = new Map<string, string[]>([['v4_staged_surcharge', ['id']]]);
    for (const c of V4_UPGRADE_LAYOUT_1.columns) {
        const table = ENTITY_TABLES[c.entity];
        if (!without.includes(`${table}.${c.propertyName}`)) {
            tables.set(table, [...(tables.get(table) ?? []), c.propertyName]);
        }
    }
    return tables;
}

describe('order pricing pre-backfill runner', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    describe('isUuidPrimaryKey()', () => {
        const metadata = (column: Record<string, unknown>) => ({ primaryColumns: [column] }) as any;

        it('returns false for an integer primary key', () => {
            expect(isUuidPrimaryKey(metadata({ generationStrategy: 'increment', type: 'int' }))).toBe(false);
        });

        it.each([
            ['a uuid generation strategy', { generationStrategy: 'uuid', type: 'varchar' }],
            ['a uuid column', { type: 'uuid' }],
            ['a varchar column', { type: 'varchar' }],
            ['a String column', { type: String }],
        ])('recognises %s', (_, column) => {
            expect(isUuidPrimaryKey(metadata(column))).toBe(true);
        });
    });

    describe('BackfillTables.writeProperty()', () => {
        const t = new BackfillTables(fakeQueryRunner(layoutTables()));

        it('writes a v4 property that replaces a v3 column to its staging column', () => {
            expect(t.writeProperty(t.line, 'adjustments')).toBe('v4Adjustments');
            expect(t.writeProperty(t.line, 'taxLines')).toBe('v4TaxLines');
            expect(t.writeProperty(t.order, 'subTotal')).toBe('v4SubTotal');
            expect(t.writeProperty(t.surcharge, 'taxLines')).toBe('v4TaxLines');
        });

        it('writes the columns of a CancellationLine to the staging columns of OrderLineReference', () => {
            expect(t.writeProperty(t.cancellation, 'linePrice')).toBe('v4LinePrice');
            expect(t.writeProperty(t.cancellation, 'taxLines')).toBe('v4TaxLines');
        });

        it('refuses to write a column that 3.x reads', () => {
            expect(() => t.writeProperty(t.cancellation, 'price')).toThrow(/has none/);
            expect(() => t.writeProperty(t.shipping, 'shippingMethodId')).toThrow(/has none/);
            expect(() => t.writeProperty(t.surcharge, 'listPrice')).toThrow(/has none/);
        });

        it('writes the staged surcharge table as it is', () => {
            expect(t.writeProperty(t.stagedSurcharge, 'listPrice')).toBe('listPrice');
        });
    });

    describe('assertBackfillSchema()', () => {
        const check = (tables: Map<string, string[]>, hasStateTable = true) => {
            const qr = fakeQueryRunner(tables, hasStateTable);
            return assertBackfillSchema(qr, new BackfillTables(qr));
        };

        it('passes when the layout columns and tables exist', async () => {
            await expect(check(layoutTables())).resolves.toBeUndefined();
        });

        it('names the missing staging columns', async () => {
            await expect(check(layoutTables(['order.v4Total', 'order_line.v4TaxLines']))).rejects.toThrow(
                'order_line.v4TaxLines is missing, order.v4Total is missing',
            );
        });

        it('names the missing tables', async () => {
            const tables = layoutTables();
            tables.delete('v4_staged_surcharge');
            await expect(check(tables, false)).rejects.toThrow(
                'the v4_staged_surcharge table is missing, the v4_upgrade_state table is missing',
            );
        });
    });

    describe('assertPreBackfillSupported()', () => {
        const queryRunner = (has: boolean) =>
            ({ connection: { hasMetadata: (name: string) => has && name === 'CancellationLine' } }) as any;

        it('runs on a 3.9 core', () => {
            expect(() => assertPreBackfillSupported(queryRunner(true))).not.toThrow();
        });

        it('refuses a core before 3.9, where a price change may not move updatedAt', () => {
            expect(() => assertPreBackfillSupported(queryRunner(false))).toThrow(
                'upgrade to 3.9.x first, or skip the pre-backfill; the v4 migration fills everything',
            );
        });
    });
});

describe('pre-backfill error and version checks', () => {
    it('retries a chunk after a deadlock or a serialization failure', () => {
        expect(isDeadlock({ driverError: { errno: 1213, code: 'ER_LOCK_DEADLOCK' } })).toBe(true);
        expect(isDeadlock({ driverError: { errno: 1213 } })).toBe(true);
        expect(isDeadlock({ driverError: { code: '40P01' } })).toBe(true);
        expect(isDeadlock({ code: '40001' })).toBe(true);
        expect(isDeadlock({ driverError: { errno: 1062, code: 'ER_DUP_ENTRY' } })).toBe(false);
        expect(isDeadlock(new Error('connection lost'))).toBe(false);
        expect(isDeadlock(undefined)).toBe(false);
    });

    it('splits the orders over workers only where MySQL or MariaDB has window functions', () => {
        expect(mysqlHasWindowFunctions('8.0.33')).toBe(true);
        expect(mysqlHasWindowFunctions('5.7.44-log')).toBe(false);
        expect(mysqlHasWindowFunctions('10.11.2-MariaDB-1:10.11.2+maria~ubu2204')).toBe(true);
        expect(mysqlHasWindowFunctions('11.8.10-MariaDB-ubu2404')).toBe(true);
        expect(mysqlHasWindowFunctions('10.2.44-MariaDB')).toBe(true);
        expect(mysqlHasWindowFunctions('10.1.48-MariaDB')).toBe(false);
    });

    it('treats only a duplicate key as a lost race for the lease', () => {
        expect(isUniqueViolation({ driverError: { code: '23505' } })).toBe(true);
        expect(isUniqueViolation({ driverError: { code: 'ER_DUP_ENTRY', errno: 1062 } })).toBe(true);
        expect(isUniqueViolation({ driverError: { code: 'SQLITE_CONSTRAINT_PRIMARYKEY' } })).toBe(true);
        expect(isUniqueViolation(new Error('UNIQUE constraint failed: v4_upgrade_state.key'))).toBe(true);
        expect(isUniqueViolation({ driverError: { code: '42P01' } })).toBe(false);
        expect(isUniqueViolation({ driverError: { code: 'ER_NO_SUCH_TABLE', errno: 1146 } })).toBe(false);
        expect(isUniqueViolation(new Error('Connection terminated unexpectedly'))).toBe(false);
    });
});
