import { describe, expect, it } from 'vitest';

import { V4_UPGRADE_LAYOUT_1 } from './layout-1';
import { V4_UPGRADE_LATEST_LAYOUT, V4_UPGRADE_LAYOUTS } from './layouts';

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

    it('names every column v4 followed by its v4 name', () => {
        for (const c of V4_UPGRADE_LAYOUT_1.columns) {
            expect(c.propertyName).toBe('v4' + c.v4Name[0].toUpperCase() + c.v4Name.slice(1));
        }
    });

    it('has one column per property name and entity', () => {
        const keys = V4_UPGRADE_LAYOUT_1.columns.map(c => `${c.entity}.${c.propertyName}`);
        expect(new Set(keys).size).toBe(keys.length);
    });
});

describe('V4_UPGRADE_LAYOUTS', () => {
    it('lists the layouts in version order, each adding to the one before', () => {
        V4_UPGRADE_LAYOUTS.forEach((layout, i) => {
            expect(layout.version).toBe(i + 1);
            const previous = V4_UPGRADE_LAYOUTS[i - 1];
            if (previous) {
                expect(layout.columns.slice(0, previous.columns.length)).toEqual(previous.columns);
                expect(layout.indices.slice(0, previous.indices.length)).toEqual(previous.indices);
                expect(layout.tables.slice(0, previous.tables.length)).toEqual(previous.tables);
            }
        });
        expect(V4_UPGRADE_LATEST_LAYOUT).toBe(V4_UPGRADE_LAYOUTS[V4_UPGRADE_LAYOUTS.length - 1].version);
    });
});
