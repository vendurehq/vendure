import { Table } from 'typeorm';
import { describe, expect, it } from 'vitest';

import { findUnfilledEntryColumns } from './v4_0_stores_prices';

describe('findUnfilledEntryColumns()', () => {
    const legacy = new Table({
        name: 'product_variant_price',
        columns: [
            {
                name: 'id',
                type: 'integer',
                isPrimary: true,
                isGenerated: true,
                generationStrategy: 'increment',
            },
            { name: 'price', type: 'integer' },
            { name: 'customFieldsNote', type: 'varchar', isNullable: true },
        ],
    });
    const entry = (extra: Table['columns'] = []) =>
        new Table({
            name: 'price_list_entry',
            columns: [
                {
                    name: 'id',
                    type: 'integer',
                    isPrimary: true,
                    isGenerated: true,
                    generationStrategy: 'increment',
                },
                { name: 'createdAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
                { name: 'priceListId', type: 'integer' },
                { name: 'productVariantId', type: 'integer' },
                { name: 'type', type: 'varchar' },
                { name: 'price', type: 'integer', isNullable: true },
                { name: 'percentage', type: 'decimal', isNullable: true },
                { name: 'minQuantity', type: 'integer', default: 1 },
                { name: 'customFieldsNote', type: 'varchar' },
                ...extra,
            ],
        });

    it('finds nothing when the copy fills every NOT NULL column', () => {
        expect(findUnfilledEntryColumns(entry(), legacy)).toEqual([]);
    });

    it('ignores nullable columns and columns with a default', () => {
        const extra = new Table({
            name: 'x',
            columns: [
                { name: 'customFieldsOptional', type: 'varchar', isNullable: true },
                { name: 'customFieldsWithDefault', type: 'varchar', default: "'x'" },
            ],
        }).columns;
        expect(findUnfilledEntryColumns(entry(extra), legacy)).toEqual([]);
    });

    // A required custom field with no default, which the v3 table lacks, would fail the copy
    it('finds a NOT NULL column without a default that the v3 table lacks', () => {
        const extra = new Table({ name: 'x', columns: [{ name: 'customFieldsSupplier', type: 'varchar' }] })
            .columns;
        expect(findUnfilledEntryColumns(entry(extra), legacy)).toEqual(['customFieldsSupplier']);
    });
});
