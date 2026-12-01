/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { getMetadataArgsStorage } from 'typeorm';
import { MetadataArgsStorage } from 'typeorm/metadata-args/MetadataArgsStorage';
import { describe, expect, it } from 'vitest';

import { coreEntitiesMap } from '../entity/entities';
import { getMoneyColumnsFor } from '../entity/money.decorator';

import {
    OrderPricingSnapshotColumn,
    V4_ORDER_PRICING_SNAPSHOT_COLUMNS,
    v4PricingSnapshotColumns,
} from './v4_0_order_pricing_snapshot_columns';

const { Order, OrderLine, ShippingLine, Surcharge, CancellationLine } = coreEntitiesMap;
const entities = { Order, OrderLine, ShippingLine, Surcharge, CancellationLine };
const key = (c: { entity: string; name?: string; kind: string }) => `${c.entity}.${c.name}:${c.kind}`;

/** How a v4 entity declares a property: through `@Money()` or a TypeORM column. */
function declaredOnEntity(entity: OrderPricingSnapshotColumn['entity'], name: string) {
    const type = entities[entity];
    const moneyColumn = getMoneyColumnsFor(type).find(c => c.name === name);
    if (moneyColumn) {
        return { kind: 'money', nullable: moneyColumn.options?.nullable === true };
    }
    const column = getMetadataArgsStorage().columns.find(c => c.target === type && c.propertyName === name);
    if (!column) {
        return undefined;
    }
    const columnType = column.options.type;
    return {
        kind:
            columnType === 'simple-json' ? 'json' : columnType === 'varchar' ? 'varchar' : String(columnType),
        nullable: column.options.nullable === true,
        name: column.options.name ?? name,
    };
}

describe('V4_ORDER_PRICING_SNAPSHOT_COLUMNS', () => {
    it('has the 24 plan B columns, the 6 from the flip, the 5 of CancellationLine and Surcharge.source, and Order.pricingProblems (spike B)', () => {
        expect(V4_ORDER_PRICING_SNAPSHOT_COLUMNS.length).toBe(37);
        expect(new Set(V4_ORDER_PRICING_SNAPSHOT_COLUMNS.map(key)).size).toBe(37);
    });

    it('matches the v4 entities: name, kind and nullable', () => {
        for (const column of V4_ORDER_PRICING_SNAPSHOT_COLUMNS) {
            const declared = declaredOnEntity(column.entity, column.name);
            expect({ column: key(column), declared }).toEqual({
                column: key(column),
                declared: expect.objectContaining({ kind: column.kind, nullable: true }),
            });
        }
    });

    it('lists every nullable money and JSON column of the v4 snapshot entities', () => {
        // Nullable columns of these entities that 3.x already has, outside the snapshot.
        const notSnapshot = [
            'CancellationLine.price',
            'CancellationLine.priceWithTax',
            'Order.pricingUpdatedAt',
            'Order.taxCountryCode',
            'OrderLine.initialListPrice',
            'OrderLine.quotedLinePrice',
            // New in spike B, but not a price: it stays null on existing lines (OSS-1606).
            'OrderLine.pricingKey',
            'ShippingLine.shippingOptionCode',
            'ShippingLine.shippingOptionName',
        ];
        const listed = new Set(V4_ORDER_PRICING_SNAPSHOT_COLUMNS.map(c => `${c.entity}.${c.name}`));
        const missing: string[] = [];
        for (const [entity, type] of Object.entries(entities)) {
            const money = getMoneyColumnsFor(type)
                .filter(c => c.options?.nullable === true)
                .map(c => c.name);
            const other = getMetadataArgsStorage()
                .columns.filter(
                    c =>
                        c.target === type &&
                        c.options.nullable === true &&
                        (c.options.type === 'simple-json' || c.options.type === 'varchar'),
                )
                .map(c => c.propertyName);
            for (const name of [...money, ...other]) {
                const id = `${entity}.${name}`;
                if (!listed.has(id) && !notSnapshot.includes(id)) {
                    missing.push(id);
                }
            }
        }
        expect(missing).toEqual([]);
    });
});

describe('v4PricingSnapshotColumns()', () => {
    /** The 3.9 money columns the modifier copies its options from, on stand-ins for the 3.9 entities. */
    function storageOf39() {
        const targets = Object.fromEntries(
            Object.keys(entities).map(name => [name, { [name]: class {} }[name]]),
        ) as Record<string, new () => unknown>;
        const storage = { columns: [] as any[] } as MetadataArgsStorage;
        const add = (entity: string, propertyName: string, options: Record<string, unknown>) =>
            storage.columns.push({ target: targets[entity], propertyName, mode: 'regular', options });
        const moneyOptions = { type: 'bigint', transformer: {} };
        add('OrderLine', 'listPrice', moneyOptions);
        add('ShippingLine', 'listPrice', moneyOptions);
        add('Surcharge', 'listPrice', moneyOptions);
        add('Order', 'subTotal', moneyOptions);
        add('CancellationLine', 'price', { ...moneyOptions, nullable: true });
        return { storage, initial: storage.columns.length };
    }

    it('declares every listed column on a 3.9 server, nullable, with the v4 name', () => {
        const { storage, initial } = storageOf39();
        void v4PricingSnapshotColumns()(storage);
        const added = storage.columns.slice(initial).map(c => ({
            entity: (c.target as any).name,
            name: c.options.name,
            kind:
                c.options.type === 'simple-json'
                    ? 'json'
                    : c.options.type === 'varchar'
                      ? 'varchar'
                      : c.options.type === 'bigint'
                        ? 'money'
                        : String(c.options.type),
        }));
        expect(added.map(key).sort()).toEqual(V4_ORDER_PRICING_SNAPSHOT_COLUMNS.map(key).sort());
        for (const column of storage.columns.slice(initial)) {
            expect(column.options.nullable).toBe(true);
            expect(column.propertyName).toMatch(/^v4[A-Z]/);
        }
    });

    it('copies the MoneyStrategy options of a known money column', () => {
        const { storage, initial } = storageOf39();
        void v4PricingSnapshotColumns()(storage);
        const total = storage.columns.slice(initial).find(c => c.options.name === 'totalWithTax')!;
        expect(total.options).toEqual(
            expect.objectContaining({ type: 'bigint', transformer: {}, nullable: true }),
        );
    });

    it('adds nothing to the v4 entities, which declare the columns themselves', () => {
        const storage = getMetadataArgsStorage();
        const before = storage.columns.length;
        // Money columns are registered by `setMoneyStrategy()` at bootstrap; here they come from the
        // decorator registry, so only the json and varchar columns are checked as already present.
        const nonMoney = V4_ORDER_PRICING_SNAPSHOT_COLUMNS.filter(c => c.kind !== 'money');
        void v4PricingSnapshotColumns(nonMoney)(storage);
        expect(storage.columns.length).toBe(before);
    });
});
