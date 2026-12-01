// The v4 order pricing snapshot (Linear OSS-1819). The 3.x migration plugin (OSS-1818) stages these
// columns on a v3 database, and the v4 migration (OSS-1835) moves them into place.

/**
 * @description
 * The kind of an order pricing snapshot column. `money` columns use the column options of the
 * configured MoneyStrategy, `json` columns are `simple-json`, and `varchar` columns hold a string.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export type OrderPricingSnapshotColumnKind = 'money' | 'json' | 'varchar';

/**
 * @description
 * A column that stores part of the price of an order.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface OrderPricingSnapshotColumn {
    /**
     * @description
     * The entity class name. `CancellationLine` lives in the `order_line_reference` table.
     */
    entity: 'Order' | 'OrderLine' | 'ShippingLine' | 'Surcharge' | 'CancellationLine';
    /**
     * @description
     * The property name, which is also the database column name.
     */
    name: string;
    kind: OrderPricingSnapshotColumnKind;
    /**
     * @description
     * `snapshot` columns hold the price of the order. A `key` column marks a line, and a backfill
     * of the snapshot leaves it alone.
     */
    role: 'snapshot' | 'key';
    nullable: boolean;
    /**
     * @description
     * The database default, if the column has one.
     */
    default?: string | number;
}

/**
 * @description
 * An index on order pricing snapshot columns.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface OrderPricingSnapshotIndex {
    entity: OrderPricingSnapshotColumn['entity'];
    /** The property names, in index order. */
    columns: string[];
    unique: boolean;
}

type Entity = OrderPricingSnapshotColumn['entity'];

const columns = (
    entity: Entity,
    kind: OrderPricingSnapshotColumnKind,
    names: string[],
    options: { nullable?: boolean; default?: string | number } = {},
): OrderPricingSnapshotColumn[] =>
    names.map(name => ({
        entity,
        name,
        kind,
        role: 'snapshot' as const,
        nullable: options.nullable ?? false,
        ...(options.default !== undefined ? { default: options.default } : {}),
    }));

/**
 * @description
 * Every column that stores the price of an order: the line, shipping and surcharge prices, the
 * order totals, the tax summary and the cancellation values, plus `OrderLine.pricingKey`.
 *
 * The entities declare these columns, and a spec checks them against this list both ways. A
 * migration from 3.x adds or fills exactly these columns.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export const V4_ORDER_PRICING_SNAPSHOT_COLUMNS: readonly OrderPricingSnapshotColumn[] = [
    ...columns(
        'OrderLine',
        'money',
        [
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
        ],
        { default: 0 },
    ),
    ...columns('OrderLine', 'json', ['charges']),
    { entity: 'OrderLine', name: 'pricingKey', kind: 'varchar', role: 'key', nullable: true },

    ...columns(
        'ShippingLine',
        'money',
        ['price', 'priceWithTax', 'discountedPrice', 'discountedPriceWithTax'],
        {
            default: 0,
        },
    ),
    ...columns('ShippingLine', 'json', ['charges']),

    ...columns('Surcharge', 'varchar', ['type'], { default: 'surcharge' }),
    ...columns('Surcharge', 'varchar', ['source'], { nullable: true }),
    ...columns('Surcharge', 'money', ['price', 'priceWithTax'], { default: 0 }),

    ...columns('Order', 'money', ['surchargeTotal', 'surchargeTotalWithTax', 'total', 'totalWithTax'], {
        default: 0,
    }),
    ...columns('Order', 'varchar', ['pricingStatus'], { default: 'final' }),
    ...columns('Order', 'json', ['taxSummary']),
    ...columns('Order', 'json', ['pricingMeta', 'pricingProblems'], { nullable: true }),

    ...columns('CancellationLine', 'money', ['linePrice', 'linePriceWithTax'], { nullable: true }),
    ...columns('CancellationLine', 'json', ['adjustments', 'charges', 'taxLines'], { nullable: true }),
];

/**
 * @description
 * The indices on {@link V4_ORDER_PRICING_SNAPSHOT_COLUMNS}. A line that the OrderPricingStrategy
 * owns, such as a free gift, has a `pricingKey` that is unique within its order.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export const V4_ORDER_PRICING_SNAPSHOT_INDICES: readonly OrderPricingSnapshotIndex[] = [
    { entity: 'OrderLine', columns: ['order', 'pricingKey'], unique: true },
];
