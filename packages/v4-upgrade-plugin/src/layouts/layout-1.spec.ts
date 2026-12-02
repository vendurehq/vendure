import { describe, expect, it } from 'vitest';

import { V4_UPGRADE_LAYOUT_1 } from './layout-1';
import { V4_UPGRADE_LATEST_LAYOUT, V4_UPGRADE_LAYOUTS } from './layouts';
import { V4UpgradeLayout } from './types';

/**
 * Layout 1 as published. Shops have exactly these columns in their database, and the v4 migration
 * (OSS-1835) recognises them by this list. **Don't edit this copy to make a test pass**: publish a
 * new layout instead.
 *
 * `Entity.propertyName kind → v4Name [replaces]`
 */
const LAYOUT_1 = `
OrderLine.v4LinePrice money → linePrice
OrderLine.v4LinePriceWithTax money → linePriceWithTax
OrderLine.v4DiscountedLinePrice money → discountedLinePrice
OrderLine.v4DiscountedLinePriceWithTax money → discountedLinePriceWithTax
OrderLine.v4ProratedLinePrice money → proratedLinePrice
OrderLine.v4ProratedLinePriceWithTax money → proratedLinePriceWithTax
OrderLine.v4UnitPrice money → unitPrice
OrderLine.v4UnitPriceWithTax money → unitPriceWithTax
OrderLine.v4DiscountedUnitPrice money → discountedUnitPrice
OrderLine.v4DiscountedUnitPriceWithTax money → discountedUnitPriceWithTax
OrderLine.v4ProratedUnitPrice money → proratedUnitPrice
OrderLine.v4ProratedUnitPriceWithTax money → proratedUnitPriceWithTax
OrderLine.v4UnitPriceChangeSinceAdded money → unitPriceChangeSinceAdded
OrderLine.v4UnitPriceWithTaxChangeSinceAdded money → unitPriceWithTaxChangeSinceAdded
OrderLine.v4Charges json → charges
OrderLine.v4PricingKey varchar → pricingKey
OrderLine.v4Adjustments json → adjustments replaces
OrderLine.v4TaxLines json → taxLines replaces
ShippingLine.v4Price money → price
ShippingLine.v4PriceWithTax money → priceWithTax
ShippingLine.v4DiscountedPrice money → discountedPrice
ShippingLine.v4DiscountedPriceWithTax money → discountedPriceWithTax
ShippingLine.v4Charges json → charges
ShippingLine.v4Adjustments json → adjustments replaces
ShippingLine.v4TaxLines json → taxLines replaces
Surcharge.v4Type varchar → type
Surcharge.v4Source varchar → source
Surcharge.v4Price money → price
Surcharge.v4PriceWithTax money → priceWithTax
Surcharge.v4TaxLines json → taxLines replaces
Order.v4SurchargeTotal money → surchargeTotal
Order.v4SurchargeTotalWithTax money → surchargeTotalWithTax
Order.v4Total money → total
Order.v4TotalWithTax money → totalWithTax
Order.v4PricingStatus varchar → pricingStatus
Order.v4PricingMeta json → pricingMeta
Order.v4PricingProblems json → pricingProblems
Order.v4TaxSummary json → taxSummary
Order.v4SubTotal money → subTotal replaces
Order.v4SubTotalWithTax money → subTotalWithTax replaces
Order.v4Shipping money → shipping replaces
Order.v4ShippingWithTax money → shippingWithTax replaces
OrderLineReference.v4LinePrice money → linePrice
OrderLineReference.v4LinePriceWithTax money → linePriceWithTax
OrderLineReference.v4Adjustments json → adjustments
OrderLineReference.v4Charges json → charges
OrderLineReference.v4TaxLines json → taxLines
`
    .trim()
    .split('\n');

describe('V4_UPGRADE_LAYOUT_1', () => {
    it('matches the published layout 1', () => {
        expect(
            V4_UPGRADE_LAYOUT_1.columns.map(c =>
                [`${c.entity}.${c.propertyName}`, c.kind, '→', c.v4Name, c.replacesV3Column ? 'replaces' : '']
                    .filter(Boolean)
                    .join(' '),
            ),
        ).toEqual(LAYOUT_1);
        expect(V4_UPGRADE_LAYOUT_1.indices).toEqual([
            {
                entity: 'OrderLine',
                name: 'IDX_v4_order_line_pricing_key',
                columns: ['order', 'v4PricingKey'],
                unique: true,
            },
        ]);
        expect(V4_UPGRADE_LAYOUT_1.tables).toEqual(['v4_staged_surcharge', 'v4_upgrade_state']);
        expect(V4_UPGRADE_LAYOUT_1.version).toBe(1);
    });

    it('has one column per property name and entity', () => {
        const keys = V4_UPGRADE_LAYOUT_1.columns.map(c => `${c.entity}.${c.propertyName}`);
        expect(new Set(keys).size).toBe(keys.length);
    });
});

/** A later layout keeps every column, index and table of the one before, in the same order. */
function addsTo(previous: V4UpgradeLayout, next: V4UpgradeLayout): boolean {
    const startsWith = <T>(a: readonly T[], b: readonly T[]) =>
        JSON.stringify(a.slice(0, b.length)) === JSON.stringify(b);
    return (
        next.version === previous.version + 1 &&
        startsWith(next.columns, previous.columns) &&
        startsWith(next.indices, previous.indices) &&
        startsWith(next.tables, previous.tables)
    );
}

describe('V4_UPGRADE_LAYOUTS', () => {
    it('starts at layout 1 and ends at the latest layout', () => {
        expect(V4_UPGRADE_LAYOUTS[0]).toBe(V4_UPGRADE_LAYOUT_1);
        expect(V4_UPGRADE_LATEST_LAYOUT).toBe(V4_UPGRADE_LAYOUTS[V4_UPGRADE_LAYOUTS.length - 1].version);
    });

    it('has each layout add to the one before', () => {
        for (let i = 1; i < V4_UPGRADE_LAYOUTS.length; i++) {
            expect(addsTo(V4_UPGRADE_LAYOUTS[i - 1], V4_UPGRADE_LAYOUTS[i]), `layout ${i + 1}`).toBe(true);
        }
    });

    it('tells a layout that adds from one that changes', () => {
        const extra = { ...V4_UPGRADE_LAYOUT_1.columns[0], propertyName: 'v4Extra', v4Name: 'extra' };
        const adds = { ...V4_UPGRADE_LAYOUT_1, version: 2, columns: [...V4_UPGRADE_LAYOUT_1.columns, extra] };
        const changes = { ...adds, columns: [extra, ...V4_UPGRADE_LAYOUT_1.columns.slice(1)] };
        expect(addsTo(V4_UPGRADE_LAYOUT_1, adds)).toBe(true);
        expect(addsTo(V4_UPGRADE_LAYOUT_1, changes)).toBe(false);
        expect(addsTo(V4_UPGRADE_LAYOUT_1, { ...adds, tables: ['v4_upgrade_state'] })).toBe(false);
    });
});
