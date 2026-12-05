import { QueryRunner } from 'typeorm';
import { describe, expect, it } from 'vitest';

import { BackfillTables } from './v4_0_order_pricing_backfill_tables';
import { V4_ORDER_PRICING_SNAPSHOT_COLUMNS } from './v4_0_order_pricing_snapshot_columns';
import {
    assertSqliteSupportsLayout,
    V4_UPGRADE_LAYOUT_1_COLUMNS,
    V4_UPGRADE_LAYOUT_INDEX,
    V4_UPGRADE_LAYOUT_TABLES,
} from './v4_0_upgrade_layout';

const entityOf = (entity: string) => (entity === 'OrderLineReference' ? 'CancellationLine' : entity);

describe('V4_UPGRADE_LAYOUT_1_COLUMNS', () => {
    // A second literal copy of layout 1 of @vendure/v4-upgrade-plugin
    // (packages/v4-upgrade-plugin/src/layouts/layout-1.ts). Core can't read the plugin, so this
    // only makes a change to core's copy deliberate. Published layouts never change.
    it('is layout 1 of @vendure/v4-upgrade-plugin', () => {
        expect(
            V4_UPGRADE_LAYOUT_1_COLUMNS.map(
                c =>
                    `${c.entity}.${c.propertyName}>${c.v4Name}${c.replacesV3Column ? ' (v3)' : ''}` +
                    (c.dropped
                        ? ` (dropped, as ${c.dropped.definedAs.entity}.${c.dropped.definedAs.v4Name})`
                        : ''),
            ),
        ).toEqual([
            'OrderLine.v4LinePrice>linePrice',
            'OrderLine.v4LinePriceWithTax>linePriceWithTax',
            'OrderLine.v4DiscountedLinePrice>discountedLinePrice',
            'OrderLine.v4DiscountedLinePriceWithTax>discountedLinePriceWithTax',
            'OrderLine.v4ProratedLinePrice>proratedLinePrice',
            'OrderLine.v4ProratedLinePriceWithTax>proratedLinePriceWithTax',
            'OrderLine.v4UnitPrice>unitPrice',
            'OrderLine.v4UnitPriceWithTax>unitPriceWithTax',
            'OrderLine.v4DiscountedUnitPrice>discountedUnitPrice',
            'OrderLine.v4DiscountedUnitPriceWithTax>discountedUnitPriceWithTax',
            'OrderLine.v4ProratedUnitPrice>proratedUnitPrice',
            'OrderLine.v4ProratedUnitPriceWithTax>proratedUnitPriceWithTax',
            'OrderLine.v4UnitPriceChangeSinceAdded>unitPriceChangeSinceAdded',
            'OrderLine.v4UnitPriceWithTaxChangeSinceAdded>unitPriceWithTaxChangeSinceAdded',
            'OrderLine.v4Charges>charges',
            'OrderLine.v4PricingKey>pricingKey',
            'OrderLine.v4Adjustments>adjustments (v3)',
            'OrderLine.v4TaxLines>taxLines (v3)',
            'ShippingLine.v4Price>price',
            'ShippingLine.v4PriceWithTax>priceWithTax',
            'ShippingLine.v4DiscountedPrice>discountedPrice',
            'ShippingLine.v4DiscountedPriceWithTax>discountedPriceWithTax',
            'ShippingLine.v4Charges>charges (dropped, as OrderLine.charges)',
            'ShippingLine.v4Adjustments>adjustments (v3)',
            'ShippingLine.v4TaxLines>taxLines (v3)',
            'Surcharge.v4Type>type',
            'Surcharge.v4Source>source',
            'Surcharge.v4Price>price',
            'Surcharge.v4PriceWithTax>priceWithTax',
            'Surcharge.v4TaxLines>taxLines (v3)',
            'Order.v4SurchargeTotal>surchargeTotal',
            'Order.v4SurchargeTotalWithTax>surchargeTotalWithTax',
            'Order.v4Total>total',
            'Order.v4TotalWithTax>totalWithTax',
            'Order.v4PricingStatus>pricingStatus',
            'Order.v4PricingMeta>pricingMeta',
            'Order.v4PricingProblems>pricingProblems',
            'Order.v4TaxSummary>taxSummary',
            'Order.v4SubTotal>subTotal (v3)',
            'Order.v4SubTotalWithTax>subTotalWithTax (v3)',
            'Order.v4Shipping>shipping (v3)',
            'Order.v4ShippingWithTax>shippingWithTax (v3)',
            'OrderLineReference.v4LinePrice>linePrice',
            'OrderLineReference.v4LinePriceWithTax>linePriceWithTax',
            'OrderLineReference.v4Adjustments>adjustments',
            'OrderLineReference.v4Charges>charges',
            'OrderLineReference.v4TaxLines>taxLines',
        ]);
        expect(V4_UPGRADE_LAYOUT_INDEX).toBe('IDX_v4_order_line_pricing_key');
        expect(V4_UPGRADE_LAYOUT_TABLES).toEqual(['v4_staged_surcharge', 'v4_upgrade_state']);
    });

    // The new columns are the snapshot columns, which the generated schema migration adds
    // nullable and without a default: the staged ones are nullable too, so the diff leaves them.
    it('stages exactly the snapshot columns that v3 has no column for', () => {
        const staged = V4_UPGRADE_LAYOUT_1_COLUMNS.filter(c => !c.replacesV3Column && !c.dropped).map(
            c => `${entityOf(c.entity)}.${c.v4Name}`,
        );
        expect(staged.sort()).toEqual(
            V4_ORDER_PRICING_SNAPSHOT_COLUMNS.map(c => `${c.entity}.${c.name}`).sort(),
        );
    });
});

describe('assertSqliteSupportsLayout', () => {
    const sqlite = { isSqlite: true } as BackfillTables;
    const withVersion = (version: string) =>
        ({ query: () => Promise.resolve([{ version }]) }) as unknown as QueryRunner;

    // OSS-1835: ALTER TABLE … DROP COLUMN needs SQLite 3.35.
    it('refuses SQLite before 3.35', async () => {
        await expect(assertSqliteSupportsLayout(withVersion('3.34.1'), sqlite)).rejects.toThrow(
            'needs SQLite 3.35 or later, for ALTER TABLE … DROP COLUMN. This database runs SQLite 3.34.1.',
        );
        await expect(assertSqliteSupportsLayout(withVersion('3.35.0'), sqlite)).resolves.toBeUndefined();
    });
});
