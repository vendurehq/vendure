import { V4StagingColumn, V4StagingColumnKind, V4StagingEntity, V4UpgradeLayout } from './types';

// Layout 1 of the v4 upgrade plugin (Linear OSS-1818). Published layouts never change: the v4
// migration (OSS-1835) recognises this exact set and renames each column to its `v4Name`.
// `layout-1.spec.ts` pins it to a literal copy.
//
// How the v4 migration consumes it (OSS-1835):
// 1. Detect: the database has layout 1 when every column (database name from the naming strategy
//    applied to `propertyName`), the index and both tables exist. With some but not all of them,
//    refuse and list what is missing. A later layout only adds, so pick the highest complete one.
// 2. Fill the orders that changed since the high-water mark in `v4_upgrade_state` (OSS-1836) and
//    those never filled.
// 3. Per column: when `replacesV3Column`, drop the v3 column of that name; then rename the staging
//    column to the naming strategy's name for `v4Name`. On 3.9, also drop the 3.9-only columns
//    that v4 replaces (`order_line_reference.price`/`priceWithTax`, `quotedLinePrice`...).
// 4. Rename `IDX_v4_order_line_pricing_key` to the v4 index name (SQLite: drop and create).
// 5. `INSERT INTO surcharge (...) SELECT ... FROM v4_staged_surcharge`, then drop
//    `v4_staged_surcharge` and `v4_upgrade_state`.
// 6. On 3.7, add `order.pricingUpdatedAt` (3.8+ has it; it isn't in the layout).

const columns = (
    entity: V4StagingEntity,
    kind: V4StagingColumnKind,
    v4Names: string[],
    replacesV3Column = false,
): V4StagingColumn[] =>
    v4Names.map(v4Name => ({
        entity,
        propertyName: 'v4' + v4Name[0].toUpperCase() + v4Name.slice(1),
        v4Name,
        kind,
        replacesV3Column,
    }));

/**
 * @description
 * Layout 1: the v4 order pricing columns, under staging names.
 *
 * * `order_line` (18): the 14 v4 line and unit prices, `charges`, `pricingKey` with a unique index
 *   on the order and the key, and the v4 `adjustments` and `taxLines`.
 * * `shipping_line` (7): `price`, `priceWithTax`, `discountedPrice`, `discountedPriceWithTax`,
 *   `charges`, `adjustments` and `taxLines`.
 * * `surcharge` (5): `type`, `source`, `price`, `priceWithTax` and `taxLines`.
 * * `order` (12): `surchargeTotal`, `surchargeTotalWithTax`, `total`, `totalWithTax`,
 *   `pricingStatus`, `pricingMeta`, `pricingProblems`, `taxSummary`, and the v4 `subTotal`,
 *   `subTotalWithTax`, `shipping` and `shippingWithTax`, which cover the order lines only.
 * * `order_line_reference` (5): the v4 cancellation line `linePrice`, `linePriceWithTax`,
 *   `adjustments`, `charges` and `taxLines`.
 * * The tables `v4_staged_surcharge` ({@link V4StagedSurcharge}) and `v4_upgrade_state`
 *   ({@link V4UpgradeState}).
 *
 * @docsCategory core plugins/V4UpgradePlugin
 * @docsPage Layouts
 */
export const V4_UPGRADE_LAYOUT_1: V4UpgradeLayout = {
    version: 1,
    columns: [
        ...columns('OrderLine', 'money', [
            'linePrice',
            'linePriceWithTax',
            'discountedLinePrice',
            'discountedLinePriceWithTax',
            'proratedLinePrice',
            'proratedLinePriceWithTax',
            'unitPrice',
            'unitPriceWithTax',
            'discountedUnitPrice',
            'discountedUnitPriceWithTax',
            'proratedUnitPrice',
            'proratedUnitPriceWithTax',
            'unitPriceChangeSinceAdded',
            'unitPriceWithTaxChangeSinceAdded',
        ]),
        ...columns('OrderLine', 'json', ['charges']),
        ...columns('OrderLine', 'varchar', ['pricingKey']),
        ...columns('OrderLine', 'json', ['adjustments', 'taxLines'], true),

        ...columns('ShippingLine', 'money', [
            'price',
            'priceWithTax',
            'discountedPrice',
            'discountedPriceWithTax',
        ]),
        ...columns('ShippingLine', 'json', ['charges']),
        ...columns('ShippingLine', 'json', ['adjustments', 'taxLines'], true),

        ...columns('Surcharge', 'varchar', ['type', 'source']),
        ...columns('Surcharge', 'money', ['price', 'priceWithTax']),
        ...columns('Surcharge', 'json', ['taxLines'], true),

        ...columns('Order', 'money', ['surchargeTotal', 'surchargeTotalWithTax', 'total', 'totalWithTax']),
        ...columns('Order', 'varchar', ['pricingStatus']),
        ...columns('Order', 'json', ['pricingMeta', 'pricingProblems', 'taxSummary']),
        ...columns('Order', 'money', ['subTotal', 'subTotalWithTax', 'shipping', 'shippingWithTax'], true),

        ...columns('OrderLineReference', 'money', ['linePrice', 'linePriceWithTax']),
        ...columns('OrderLineReference', 'json', ['adjustments', 'charges', 'taxLines']),
    ],
    indices: [
        // A line that the v4 OrderPricingStrategy owns, such as a free gift, has a key unique
        // within its order.
        {
            entity: 'OrderLine',
            name: 'IDX_v4_order_line_pricing_key',
            columns: ['order', 'v4PricingKey'],
            unique: true,
        },
    ],
    tables: ['v4_staged_surcharge', 'v4_upgrade_state'],
};
