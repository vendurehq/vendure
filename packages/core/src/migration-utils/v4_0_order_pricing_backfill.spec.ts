import { Table } from 'typeorm';
import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../config/config-helpers';

import { assertBackfillSchema } from './v4_0_order_pricing_backfill';
import { isUuidPrimaryKey } from './v4_0_order_pricing_backfill_tables';
import { V4_ORDER_PRICING_SNAPSHOT_COLUMNS } from './v4_0_order_pricing_snapshot_columns';

describe('order pricing backfill runner', () => {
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

    describe('assertBackfillSchema()', () => {
        const tablePaths = {
            Order: 'order',
            OrderLine: 'order_line',
            ShippingLine: 'shipping_line',
            Surcharge: 'surcharge',
            CancellationLine: 'order_line_reference',
        };
        const t = {
            order: { tablePath: 'order' },
            line: { tablePath: 'order_line' },
            shipping: { tablePath: 'shipping_line' },
            surcharge: { tablePath: 'surcharge' },
            cancellation: { tablePath: 'order_line_reference' },
            columnName: (_: unknown, property: string) =>
                property === 'shippingMethod' ? 'shippingMethodId' : property,
        } as any;
        // A v3.8 database after the v4 migration added the snapshot columns, nullable.
        const columnsOf = (options: { without?: string[]; methodNullable?: boolean } = {}) => {
            const columns = new Map<string, Array<{ name: string; isNullable: boolean }>>();
            const add = (table: string, name: string, isNullable = true) => {
                if (!options.without?.includes(`${table}.${name}`)) {
                    columns.set(table, [...(columns.get(table) ?? []), { name, isNullable }]);
                }
            };
            for (const c of V4_ORDER_PRICING_SNAPSHOT_COLUMNS) {
                add(tablePaths[c.entity], c.name);
            }
            add('order_line_reference', 'price');
            add('order_line_reference', 'priceWithTax');
            add('shipping_line', 'shippingMethodId', options.methodNullable ?? true);
            return {
                query: () => Promise.resolve([{ version: '3.45.1' }]),
                getTable: (name: string) =>
                    Promise.resolve(
                        new Table({
                            name,
                            columns: (columns.get(name) ?? []).map(c => ({ ...c, type: 'integer' })),
                        }),
                    ),
            };
        };

        it('accepts the v4 columns, with a nullable shipping method', async () => {
            await expect(assertBackfillSchema(columnsOf(), t)).resolves.toBeUndefined();
        });

        // A v3.8 database has no CancellationLine prices, which v3.9 added.
        it('names the columns the v4 schema migration has not added yet', async () => {
            await expect(
                assertBackfillSchema(
                    columnsOf({
                        without: ['order_line_reference.price', 'order_line_reference.priceWithTax'],
                    }),
                    t,
                ),
            ).rejects.toThrow(
                'as nullable: order_line_reference.price is missing, order_line_reference.priceWithTax is missing.',
            );
            await expect(assertBackfillSchema(columnsOf({ without: ['order.total'] }), t)).rejects.toThrow(
                'order.total is missing',
            );
        });

        it('refuses SQLite before 3.33, which has no UPDATE … FROM', async () => {
            const sqlite = { ...t, isSqlite: true };
            const withVersion = (version: string) => ({
                ...columnsOf(),
                query: () => Promise.resolve([{ version }]),
            });
            await expect(assertBackfillSchema(withVersion('3.33.0'), sqlite)).resolves.toBeUndefined();
            await expect(assertBackfillSchema(withVersion('3.32.3'), sqlite)).rejects.toThrow(
                'needs SQLite 3.33 or later, for UPDATE … FROM. This database runs SQLite 3.32.3.',
            );
        });

        it('refuses a shipping method that cannot be null', async () => {
            await expect(assertBackfillSchema(columnsOf({ methodNullable: false }), t)).rejects.toThrow(
                'shipping_line.shippingMethodId is NOT NULL',
            );
        });
    });
});
