import { beforeAll, describe, expect, it } from 'vitest';

import { ensureConfigLoaded } from '../config/config-helpers';

import { assertNumericIds } from './v4_0_order_pricing_backfill';

describe('order pricing backfill runner', () => {
    beforeAll(async () => {
        await ensureConfigLoaded();
    });

    describe('assertNumericIds()', () => {
        const tables = (column: Record<string, unknown>) => ({ order: { primaryColumns: [column] } }) as any;

        it('accepts an integer primary key', () => {
            expect(() =>
                assertNumericIds(tables({ generationStrategy: 'increment', type: 'int' })),
            ).not.toThrow();
        });

        it.each([
            ['a uuid generation strategy', { generationStrategy: 'uuid', type: 'varchar' }],
            ['a uuid column', { type: 'uuid' }],
            ['a varchar column', { type: 'varchar' }],
            ['a String column', { type: String }],
        ])('refuses %s', (_, column) => {
            expect(() => assertNumericIds(tables(column))).toThrow(/numeric entity IDs only/);
        });
    });
});
