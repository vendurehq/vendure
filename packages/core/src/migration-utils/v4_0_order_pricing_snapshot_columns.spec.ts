/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { satisfies } from 'semver';
import { MetadataArgsStorage } from 'typeorm/metadata-args/MetadataArgsStorage';
import { describe, expect, it } from 'vitest';

import { coreEntitiesMap } from '../entity/entities';
import { getCompatibility } from '../plugin/plugin-metadata';

import {
    V4_ORDER_PRICING_COLUMNS,
    V4_ORDER_PRICING_INDICES,
    V4_ORDER_PRICING_SNAPSHOT_COLUMNS,
    v4PricingSnapshotColumns,
} from './v4_0_order_pricing_snapshot_columns';
import { V4PricingSnapshotPlugin } from './v4_0_order_pricing_snapshot_plugin';

/**
 * The list as frozen at the 3.9.0 release (OSS-1818). Plan B shops have exactly these columns in
 * their 3.9 database. **Don't edit this copy to make a test pass**: a change here means the v4
 * migration generator proposes `ALTER`s for those shops.
 *
 * `entity.name kind role [replaces]`
 */
const FROZEN_AT_3_9_0 = `
OrderLine.linePrice money snapshot
OrderLine.linePriceWithTax money snapshot
OrderLine.discountedLinePrice money snapshot
OrderLine.discountedLinePriceWithTax money snapshot
OrderLine.proratedLinePrice money snapshot
OrderLine.proratedLinePriceWithTax money snapshot
OrderLine.unitPrice money snapshot
OrderLine.unitPriceWithTax money snapshot
OrderLine.discountedUnitPrice money snapshot
OrderLine.discountedUnitPriceWithTax money snapshot
OrderLine.proratedUnitPrice money snapshot
OrderLine.proratedUnitPriceWithTax money snapshot
OrderLine.unitPriceChangeSinceAdded money snapshot
OrderLine.unitPriceWithTaxChangeSinceAdded money snapshot
OrderLine.charges json snapshot
OrderLine.pricingKey varchar key
OrderLine.v4Adjustments json staging adjustments
OrderLine.v4TaxLines json staging taxLines
ShippingLine.price money snapshot
ShippingLine.priceWithTax money snapshot
ShippingLine.discountedPrice money snapshot
ShippingLine.discountedPriceWithTax money snapshot
ShippingLine.charges json snapshot
ShippingLine.v4Adjustments json staging adjustments
ShippingLine.v4TaxLines json staging taxLines
Surcharge.type varchar snapshot
Surcharge.source varchar snapshot
Surcharge.price money snapshot
Surcharge.priceWithTax money snapshot
Surcharge.v4TaxLines json staging taxLines
Order.surchargeTotal money snapshot
Order.surchargeTotalWithTax money snapshot
Order.total money snapshot
Order.totalWithTax money snapshot
Order.pricingStatus varchar snapshot
Order.pricingMeta json snapshot
Order.pricingProblems json snapshot
Order.taxSummary json snapshot
Order.v4SubTotal money staging subTotal
Order.v4SubTotalWithTax money staging subTotalWithTax
Order.v4Shipping money staging shipping
Order.v4ShippingWithTax money staging shippingWithTax
CancellationLine.linePrice money snapshot
CancellationLine.linePriceWithTax money snapshot
CancellationLine.adjustments json snapshot
CancellationLine.charges json snapshot
CancellationLine.taxLines json snapshot
`
    .trim()
    .split('\n');

const describeColumn = (c: { entity: string; name: string; kind: string; role: string; replaces?: string }) =>
    [`${c.entity}.${c.name}`, c.kind, c.role, c.replaces].filter(Boolean).join(' ');

const ENTITIES = ['Order', 'OrderLine', 'ShippingLine', 'Surcharge', 'CancellationLine'] as const;

/**
 * An empty metadata storage with the core entities' 3.9 money columns, which the modifier copies its
 * options from. (On a real server `setMoneyStrategy()` registers them at bootstrap.)
 */
function storageOf39() {
    const targets = Object.fromEntries(ENTITIES.map(name => [name, coreEntitiesMap[name]])) as Record<
        string,
        new () => unknown
    >;
    const storage = { columns: [] as any[], indices: [] as any[] } as unknown as MetadataArgsStorage;
    const add = (entity: string, propertyName: string, options: Record<string, unknown>) =>
        storage.columns.push({ target: targets[entity], propertyName, mode: 'regular', options });
    const moneyOptions = { type: 'bigint', transformer: {}, default: 0 };
    add('OrderLine', 'listPrice', moneyOptions);
    add('ShippingLine', 'listPrice', moneyOptions);
    add('Surcharge', 'listPrice', moneyOptions);
    add('Order', 'subTotal', moneyOptions);
    add('CancellationLine', 'price', { ...moneyOptions, nullable: true });
    return { storage, targets, initial: storage.columns.length };
}

const kindOf = (type: unknown) =>
    type === 'simple-json'
        ? 'json'
        : type === 'varchar'
          ? 'varchar'
          : type === 'bigint'
            ? 'money'
            : String(type);

describe('V4_ORDER_PRICING_COLUMNS', () => {
    it('matches the list frozen at 3.9.0', () => {
        expect(V4_ORDER_PRICING_COLUMNS.map(describeColumn)).toEqual(FROZEN_AT_3_9_0);
    });

    it('has 37 snapshot columns, 1 key column and 9 staging columns', () => {
        const count = (role: string) => V4_ORDER_PRICING_COLUMNS.filter(c => c.role === role).length;
        expect([count('snapshot'), count('key'), count('staging')]).toEqual([37, 1, 9]);
        expect(V4_ORDER_PRICING_SNAPSHOT_COLUMNS).toHaveLength(37);
    });

    it('has the unique index on the order and the pricing key', () => {
        expect(V4_ORDER_PRICING_INDICES).toEqual([
            { entity: 'OrderLine', columns: ['order', 'pricingKey'], unique: true },
        ]);
    });
});

describe('v4PricingSnapshotColumns()', () => {
    it('declares every listed column on a 3.9 server: nullable, no default, with its database name', () => {
        const { storage, initial } = storageOf39();
        void v4PricingSnapshotColumns()(storage);
        const added = storage.columns.slice(initial);
        expect(
            added.map(c => `${(c.target as any).name}.${c.options.name} ${kindOf(c.options.type)}`),
        ).toEqual(V4_ORDER_PRICING_COLUMNS.map(c => `${c.entity}.${c.name} ${c.kind}`));
        for (const column of added) {
            expect(column.options.nullable).toBe(true);
            expect(column.options.default).toBeUndefined();
        }
    });

    it('prefixes the property names with v4, so they miss the 3.9 getters', () => {
        const { storage, initial } = storageOf39();
        void v4PricingSnapshotColumns()(storage);
        const property = (name: string) => storage.columns.slice(initial).find(c => c.options.name === name)!;
        expect(property('linePrice').propertyName).toBe('v4LinePrice');
        expect(property('pricingKey').propertyName).toBe('v4PricingKey');
        expect(property('v4Adjustments').propertyName).toBe('v4Adjustments');
        expect(property('v4SubTotal').propertyName).toBe('v4SubTotal');
        for (const column of storage.columns.slice(initial)) {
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

    it('adds the unique index on the order and the v4 property of the pricing key', () => {
        const { storage, targets } = storageOf39();
        void v4PricingSnapshotColumns()(storage);
        expect(storage.indices).toEqual([
            { target: targets.OrderLine, columns: ['order', 'v4PricingKey'], unique: true },
        ]);
    });

    it('adds nothing when it runs again', () => {
        const { storage } = storageOf39();
        void v4PricingSnapshotColumns()(storage);
        const columns = storage.columns.length;
        void v4PricingSnapshotColumns()(storage);
        expect(storage.columns.length).toBe(columns);
        expect(storage.indices).toHaveLength(1);
    });

    it('adds nothing for a column or index the entity declares itself (a v4 server)', () => {
        const { storage, targets, initial } = storageOf39();
        storage.columns.push({
            target: targets.OrderLine,
            propertyName: 'pricingKey',
            mode: 'regular',
            options: { type: 'varchar', nullable: true },
        });
        storage.indices.push({ target: targets.OrderLine, columns: ['order', 'pricingKey'], unique: true });
        void v4PricingSnapshotColumns()(storage);
        const names = storage.columns.slice(initial + 1).map(c => c.options.name);
        expect(names).not.toContain('pricingKey');
        expect(storage.indices).toHaveLength(1);
    });

    it('ignores a column of the same name on another class with the same entity name', () => {
        const { storage, initial } = storageOf39();
        const OrderLine = { OrderLine: class {} }.OrderLine;
        storage.columns.push({
            target: OrderLine,
            propertyName: 'pricingKey',
            mode: 'regular',
            options: { type: 'varchar', nullable: true },
        });
        void v4PricingSnapshotColumns()(storage);
        const added = storage.columns.slice(initial + 1).filter(c => c.target === coreEntitiesMap.OrderLine);
        expect(added.map(c => c.options.name)).toContain('pricingKey');
    });

    it('throws when a 3.9 money column to copy from is missing', () => {
        const storage = { columns: [], indices: [] } as unknown as MetadataArgsStorage;
        expect(() => v4PricingSnapshotColumns()(storage)).toThrow(/cannot find OrderLine\.listPrice/);
    });
});

describe('V4PricingSnapshotPlugin', () => {
    it('is compatible with 3.x and refuses v4, including its prereleases', () => {
        const range = getCompatibility(V4PricingSnapshotPlugin)!;
        const check = (version: string) =>
            satisfies(version, range, { loose: true, includePrerelease: true });
        expect([check('3.8.2'), check('3.9.0'), check('3.9.5')]).toEqual([true, true, true]);
        expect([check('4.0.0-next.0'), check('4.0.0'), check('4.1.0')]).toEqual([false, false, false]);
    });
});
