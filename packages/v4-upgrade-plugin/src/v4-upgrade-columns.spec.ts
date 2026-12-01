/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { Order, OrderLine, OrderLineReference, ShippingLine, Surcharge } from '@vendure/core';
import { MetadataArgsStorage } from 'typeorm/metadata-args/MetadataArgsStorage';
import { describe, expect, it } from 'vitest';

import { V4_UPGRADE_LAYOUT_1 } from './layouts/layout-1';
import { v4UpgradeColumns } from './v4-upgrade-columns';

const TARGETS: Record<string, unknown> = { Order, OrderLine, OrderLineReference, ShippingLine, Surcharge };
const MONEY_OPTIONS = { type: 'bigint', transformer: {}, default: 0 };

/**
 * A metadata storage with `Order.subTotal`, which the modifier copies the money options from. On a
 * real server `setMoneyStrategy()` declares it at bootstrap.
 */
function storage() {
    const s = { columns: [] as any[], indices: [] as any[] } as unknown as MetadataArgsStorage;
    s.columns.push({ target: Order, propertyName: 'subTotal', mode: 'regular', options: MONEY_OPTIONS });
    return s;
}

const added = (s: MetadataArgsStorage) => s.columns.slice(1);
const kindOf = (type: unknown) => (type === 'simple-json' ? 'json' : type === 'bigint' ? 'money' : type);

describe('v4UpgradeColumns()', () => {
    it('declares every column of the layout: nullable, no default, no explicit database name', () => {
        const s = storage();
        void v4UpgradeColumns(V4_UPGRADE_LAYOUT_1)(s);
        expect(added(s).map(c => [c.target, c.propertyName, kindOf(c.options.type)])).toEqual(
            V4_UPGRADE_LAYOUT_1.columns.map(c => [TARGETS[c.entity], c.propertyName, c.kind]),
        );
        for (const column of added(s)) {
            expect(column.mode).toBe('regular');
            expect(column.options.nullable).toBe(true);
            expect(column.options.default).toBeUndefined();
            expect(column.options.name).toBeUndefined();
        }
    });

    it('copies the MoneyStrategy options of Order.subTotal', () => {
        const s = storage();
        void v4UpgradeColumns(V4_UPGRADE_LAYOUT_1)(s);
        const total = added(s).find(c => c.propertyName === 'v4TotalWithTax')!;
        expect(total.options).toEqual({
            type: 'bigint',
            transformer: {},
            nullable: true,
            default: undefined,
        });
    });

    it('adds the named unique index on the order and the pricing key', () => {
        const s = storage();
        void v4UpgradeColumns(V4_UPGRADE_LAYOUT_1)(s);
        expect(s.indices).toEqual([
            {
                target: OrderLine,
                name: 'IDX_v4_order_line_pricing_key',
                columns: ['order', 'v4PricingKey'],
                unique: true,
            },
        ]);
    });

    it('adds nothing when it runs again', () => {
        const s = storage();
        void v4UpgradeColumns(V4_UPGRADE_LAYOUT_1)(s);
        const counts = [s.columns.length, s.indices.length];
        void v4UpgradeColumns(V4_UPGRADE_LAYOUT_1)(s);
        expect([s.columns.length, s.indices.length]).toEqual(counts);
    });

    it('changes no column that is already declared', () => {
        const s = storage();
        const before = JSON.stringify(s.columns);
        void v4UpgradeColumns(V4_UPGRADE_LAYOUT_1)(s);
        expect(JSON.stringify(s.columns.slice(0, 1))).toBe(before);
        expect(added(s).every(c => c.propertyName.startsWith('v4'))).toBe(true);
    });

    it('throws when Order.subTotal is missing', () => {
        const s = { columns: [], indices: [] } as unknown as MetadataArgsStorage;
        expect(() => v4UpgradeColumns(V4_UPGRADE_LAYOUT_1)(s)).toThrow('Order.subTotal');
    });
});
