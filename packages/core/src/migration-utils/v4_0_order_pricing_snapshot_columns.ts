import { ColumnOptions } from 'typeorm';
import { MetadataArgsStorage } from 'typeorm/metadata-args/MetadataArgsStorage';

import { EntityMetadataModifier } from '../config/entity-metadata/entity-metadata-modifier';
import { Order } from '../entity/order/order.entity';
import { OrderLine } from '../entity/order-line/order-line.entity';
import { CancellationLine } from '../entity/order-line-reference/cancellation-line.entity';
import { ShippingLine } from '../entity/shipping-line/shipping-line.entity';
import { Surcharge } from '../entity/surcharge/surcharge.entity';

// The v4 order pricing work (Linear OSS-1562, spec in the RFC OSS-1571, this list OSS-1818).
// "Staging" columns serve the 3.9.x pre-backfill (OSS-1836), plan B in RFC 6.8.

/**
 * @description
 * The kind of a v4 order pricing column. `money` columns use the column options of the configured
 * MoneyStrategy, `json` columns are `simple-json` (as `adjustments` and `taxLines`), and `varchar`
 * columns hold a string.
 *
 * @since 3.9.0
 * @docsCategory migration
 * @docsPage v4PricingSnapshotColumns
 */
export type OrderPricingColumnKind = 'money' | 'json' | 'varchar';

/**
 * @description
 * What a v4 order pricing column is for:
 *
 * * `snapshot`: a price that v4 stores on the order or one of its parts. The v4 entities declare
 *   it, and the v4 migration fills it for existing orders.
 * * `key`: a v4 column that holds no price (`OrderLine.pricingKey`). The v4 entities declare it,
 *   and the v4 migration leaves it null.
 * * `staging`: holds the v4 value of a column that 3.x still reads (`adjustments`, `taxLines`,
 *   `subTotal`, `shipping`), so it can be filled on a running 3.x server without changing what 3.x
 *   shows. The v4 migration drops the 3.x column and renames the staging column into its place.
 *   The v4 entities don't declare staging columns.
 *
 * @since 3.9.0
 * @docsCategory migration
 * @docsPage v4PricingSnapshotColumns
 */
export type OrderPricingColumnRole = 'snapshot' | 'key' | 'staging';

/**
 * @description
 * One column of the v4 order pricing list.
 *
 * @since 3.9.0
 * @docsCategory migration
 * @docsPage v4PricingSnapshotColumns
 */
export interface OrderPricingSnapshotColumn {
    /** The core entity. `CancellationLine` lives in the `order_line_reference` table. */
    entity: 'Order' | 'OrderLine' | 'ShippingLine' | 'Surcharge' | 'CancellationLine';
    /**
     * The database column name. For `snapshot` and `key` columns this is also the v4 property name.
     * For `staging` columns it starts with `v4`, and the v4 migration renames it to the name in
     * `replaces`.
     */
    name: string;
    kind: OrderPricingColumnKind;
    role: OrderPricingColumnRole;
    /** For a `staging` column: the 3.x column whose place it takes in v4. */
    replaces?: string;
}

/**
 * @description
 * An index of the v4 order pricing list. `columns` are property names, as in `@Index()`; the
 * modifier maps a v4 property name to its `v4…` property on 3.9.
 *
 * @since 3.9.0
 * @docsCategory migration
 * @docsPage v4PricingSnapshotColumns
 */
export interface OrderPricingSnapshotIndex {
    entity: OrderPricingSnapshotColumn['entity'];
    columns: string[];
    unique: boolean;
}

type Entity = OrderPricingSnapshotColumn['entity'];

const snapshot = (entity: Entity, kind: OrderPricingColumnKind, names: string[]) =>
    names.map(name => ({ entity, name, kind, role: 'snapshot' as const }));

const staging = (entity: Entity, kind: OrderPricingColumnKind, replaces: string[]) =>
    replaces.map(r => ({
        entity,
        name: 'v4' + r[0].toUpperCase() + r.slice(1),
        kind,
        role: 'staging' as const,
        replaces: r,
    }));

/**
 * @description
 * Every column that v4 order pricing adds to the order tables. All of them are nullable and have no
 * database default: on 3.x they stay null until something fills them ahead of the upgrade.
 *
 * **This list doesn't change after the 3.9.0 release.** A shop can add these columns to its 3.x
 * database with {@link V4PricingSnapshotPlugin}. The v4 entities declare the `snapshot` and `key`
 * columns with exactly these names, kinds and options, so for that shop the v4 migration generator
 * proposes no `ALTER` for them.
 *
 * Per table: `order_line` 18, `shipping_line` 7, `surcharge` 5, `order` 12,
 * `order_line_reference` 5. Of these, 37 are `snapshot` columns, 1 is a `key` column and 9 are
 * `staging` columns.
 *
 * @since 3.9.0
 * @docsCategory migration
 * @docsPage v4PricingSnapshotColumns
 */
export const V4_ORDER_PRICING_COLUMNS: readonly OrderPricingSnapshotColumn[] = [
    ...snapshot('OrderLine', 'money', [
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
    ...snapshot('OrderLine', 'json', ['charges']),
    { entity: 'OrderLine', name: 'pricingKey', kind: 'varchar', role: 'key' },
    ...staging('OrderLine', 'json', ['adjustments', 'taxLines']),

    ...snapshot('ShippingLine', 'money', [
        'price',
        'priceWithTax',
        'discountedPrice',
        'discountedPriceWithTax',
    ]),
    ...snapshot('ShippingLine', 'json', ['charges']),
    ...staging('ShippingLine', 'json', ['adjustments', 'taxLines']),

    ...snapshot('Surcharge', 'varchar', ['type', 'source']),
    ...snapshot('Surcharge', 'money', ['price', 'priceWithTax']),
    ...staging('Surcharge', 'json', ['taxLines']),

    ...snapshot('Order', 'money', ['surchargeTotal', 'surchargeTotalWithTax', 'total', 'totalWithTax']),
    ...snapshot('Order', 'varchar', ['pricingStatus']),
    ...snapshot('Order', 'json', ['pricingMeta', 'pricingProblems', 'taxSummary']),
    ...staging('Order', 'money', ['subTotal', 'subTotalWithTax', 'shipping', 'shippingWithTax']),

    ...snapshot('CancellationLine', 'money', ['linePrice', 'linePriceWithTax']),
    ...snapshot('CancellationLine', 'json', ['adjustments', 'charges', 'taxLines']),
];

/**
 * @description
 * The 37 prices that v4 stores on an order and its parts: the `snapshot` entries of
 * {@link V4_ORDER_PRICING_COLUMNS}.
 *
 * @since 3.9.0
 * @docsCategory migration
 * @docsPage v4PricingSnapshotColumns
 */
export const V4_ORDER_PRICING_SNAPSHOT_COLUMNS: readonly OrderPricingSnapshotColumn[] =
    V4_ORDER_PRICING_COLUMNS.filter(c => c.role === 'snapshot');

/**
 * @description
 * The indices that v4 order pricing adds. Like {@link V4_ORDER_PRICING_COLUMNS}, this list doesn't
 * change after the 3.9.0 release.
 *
 * @since 3.9.0
 * @docsCategory migration
 * @docsPage v4PricingSnapshotColumns
 */
export const V4_ORDER_PRICING_INDICES: readonly OrderPricingSnapshotIndex[] = [
    // A line the OrderPricingStrategy owns, such as a free gift, has a key unique within its order.
    { entity: 'OrderLine', columns: ['order', 'pricingKey'], unique: true },
];

/**
 * A money column of the same entity that exists on 3.9. A new money column copies its options,
 * which carry the type of the configured MoneyStrategy, and its target.
 */
const KNOWN_COLUMNS: Record<Entity, string> = {
    OrderLine: 'listPrice',
    ShippingLine: 'listPrice',
    Surcharge: 'listPrice',
    Order: 'subTotal',
    CancellationLine: 'price',
};

const ENTITY_CLASSES: Record<Entity, unknown> = {
    Order,
    OrderLine,
    ShippingLine,
    Surcharge,
    CancellationLine,
};

/** The 3.x property name of a listed column. 3.x has getters with the v4 names. */
function propertyNameOf39(column: Pick<OrderPricingSnapshotColumn, 'name' | 'role'>): string {
    return column.role === 'staging'
        ? column.name
        : 'v4' + column.name[0].toUpperCase() + column.name.slice(1);
}

/**
 * @description
 * Adds the v4 order pricing columns to a 3.x server, so a large shop can create and fill them before
 * it upgrades, which shortens the upgrade. An {@link EntityMetadataModifier} that declares every
 * column of {@link V4_ORDER_PRICING_COLUMNS} as a nullable column, and the indices of
 * {@link V4_ORDER_PRICING_INDICES}. The 3.x server then runs with the columns in place, and neither
 * `synchronize` nor the migration generator drops them or proposes any change to them.
 *
 * Property names are prefixed with `v4` (`v4LinePrice`), so they don't clash with the 3.x getters.
 * The database names are the v4 ones. Nothing in 3.x reads these properties.
 *
 * Use {@link V4PricingSnapshotPlugin}, which adds this modifier and also registers the staging
 * table for migration surcharges.
 *
 * The modifier skips a column or index that an entity already declares. It is meant for 3.x only:
 * on v4, whose entities declare no staging columns, it would add them.
 *
 * @since 3.9.0
 * @docsCategory migration
 * @docsPage v4PricingSnapshotColumns
 * @docsWeight 0
 */
export function v4PricingSnapshotColumns(
    columns: readonly OrderPricingSnapshotColumn[] = V4_ORDER_PRICING_COLUMNS,
    indices: readonly OrderPricingSnapshotIndex[] = V4_ORDER_PRICING_INDICES,
): EntityMetadataModifier {
    return (storage: MetadataArgsStorage) => {
        const known = (entity: Entity) => {
            const propertyName = KNOWN_COLUMNS[entity];
            const column = storage.columns.find(
                c => c.propertyName === propertyName && c.target === ENTITY_CLASSES[entity],
            );
            if (!column) {
                throw new Error(`v4PricingSnapshotColumns: cannot find ${entity}.${propertyName}`);
            }
            return column;
        };
        for (const column of columns) {
            const exists = storage.columns.some(
                c =>
                    c.target === ENTITY_CLASSES[column.entity] &&
                    (c.options.name ?? c.propertyName) === column.name,
            );
            if (exists) {
                // Declared by the entity itself, or by an earlier run of this modifier.
                continue;
            }
            const base = known(column.entity);
            const options: ColumnOptions =
                column.kind === 'money'
                    ? { ...base.options, name: column.name, nullable: true, default: undefined }
                    : {
                          name: column.name,
                          nullable: true,
                          type: column.kind === 'json' ? 'simple-json' : 'varchar',
                      };
            storage.columns.push({
                target: base.target,
                propertyName: propertyNameOf39(column),
                mode: 'regular',
                options,
            });
        }
        for (const index of indices) {
            const target = known(index.entity).target;
            const propertyNames = index.columns.map(name => {
                const listed = columns.find(c => c.entity === index.entity && c.name === name);
                if (!listed) {
                    return name;
                }
                // On a v4 server the entity declares the column under its v4 name.
                const declared = storage.columns.find(
                    c => c.target === target && (c.options.name ?? c.propertyName) === listed.name,
                );
                return declared?.propertyName ?? propertyNameOf39(listed);
            });
            const exists = storage.indices.some(
                i =>
                    i.target === target &&
                    Array.isArray(i.columns) &&
                    i.columns.length === propertyNames.length &&
                    i.columns.every((c, k) => c === propertyNames[k]),
            );
            if (!exists) {
                storage.indices.push({ target, columns: propertyNames, unique: index.unique });
            }
        }
    };
}
