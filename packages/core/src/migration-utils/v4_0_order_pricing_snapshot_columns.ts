import { ColumnOptions } from 'typeorm';
import { MetadataArgsStorage } from 'typeorm/metadata-args/MetadataArgsStorage';

import { EntityMetadataModifier } from '../config/entity-metadata/entity-metadata-modifier';

/**
 * @description
 * The kind of a v4 order pricing snapshot column. `money` columns use the column options of the
 * configured MoneyStrategy, `json` columns are `simple-json` (as `adjustments` and `taxLines`), and
 * `varchar` columns hold a string union.
 */
export type OrderPricingSnapshotColumnKind = 'money' | 'json' | 'varchar';

export interface OrderPricingSnapshotColumn {
    /** The entity class name. `CancellationLine` lives in the `order_line_reference` table. */
    entity: 'Order' | 'OrderLine' | 'ShippingLine' | 'Surcharge' | 'CancellationLine';
    /** The database column name, which is also the v4 property name. */
    name: string;
    kind: OrderPricingSnapshotColumnKind;
}

const money = (entity: OrderPricingSnapshotColumn['entity'], names: string[]) =>
    names.map(name => ({ entity, name, kind: 'money' as const }));

/**
 * @description
 * Every column the v4 order pricing snapshot adds (RFC OSS-1571, 6.1). All of them are nullable:
 * on v3 they stay null until the pre-backfill or the v4 backfill fills them.
 *
 * This is the one list of these columns. The v4 entities declare them, and
 * {@link v4PricingSnapshotColumns} declares them on a 3.9 server (plan B). A spec checks both
 * against this list, so a shop that ran plan B gets no `ALTER` statements from the v4 migration.
 */
export const V4_ORDER_PRICING_SNAPSHOT_COLUMNS: readonly OrderPricingSnapshotColumn[] = [
    ...money('OrderLine', [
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
    { entity: 'OrderLine', name: 'charges', kind: 'json' },
    ...money('ShippingLine', ['price', 'priceWithTax', 'discountedPrice', 'discountedPriceWithTax']),
    { entity: 'ShippingLine', name: 'charges', kind: 'json' },
    { entity: 'Surcharge', name: 'type', kind: 'varchar' },
    { entity: 'Surcharge', name: 'source', kind: 'varchar' },
    ...money('Surcharge', ['price', 'priceWithTax']),
    ...money('Order', ['surchargeTotal', 'surchargeTotalWithTax', 'total', 'totalWithTax']),
    { entity: 'Order', name: 'pricingStatus', kind: 'varchar' },
    { entity: 'Order', name: 'pricingMeta', kind: 'json' },
    { entity: 'Order', name: 'pricingProblems', kind: 'json' },
    { entity: 'Order', name: 'taxSummary', kind: 'json' },
    ...money('CancellationLine', ['linePrice', 'linePriceWithTax']),
    { entity: 'CancellationLine', name: 'adjustments', kind: 'json' },
    { entity: 'CancellationLine', name: 'charges', kind: 'json' },
    { entity: 'CancellationLine', name: 'taxLines', kind: 'json' },
];

/**
 * A money column of the same entity that exists on 3.9. A new money column copies its options,
 * which carry the type of the configured MoneyStrategy, and its target.
 */
const KNOWN_MONEY_COLUMNS: Record<OrderPricingSnapshotColumn['entity'], string> = {
    OrderLine: 'listPrice',
    ShippingLine: 'listPrice',
    Surcharge: 'listPrice',
    Order: 'subTotal',
    CancellationLine: 'price',
};

/**
 * @description
 * Plan B for large shops (RFC OSS-1571, 6.8): an {@link EntityMetadataModifier} for a **3.9**
 * server that declares every v4 order pricing snapshot column as a nullable column, so the 3.9
 * server runs with the columns in place and `vendure migrate` neither drops them nor proposes any
 * change to them. A pre-backfill then fills them on the live v3 database, and the v4 migration
 * only backfills the orders changed since.
 *
 * Property names are prefixed with `v4` (`v4LinePrice`), so they don't clash with the 3.9 getters.
 * The database names are the v4 ones. Ships in a 3.9.x `migration-utils`; the v4 entities declare
 * the same columns themselves.
 *
 * ```ts
 * entityOptions: { metadataModifiers: [v4PricingSnapshotColumns()] },
 * ```
 */
export function v4PricingSnapshotColumns(
    columns: readonly OrderPricingSnapshotColumn[] = V4_ORDER_PRICING_SNAPSHOT_COLUMNS,
): EntityMetadataModifier {
    return (storage: MetadataArgsStorage) => {
        const known = (entity: string, propertyName: string) => {
            const column = storage.columns.find(
                c => c.propertyName === propertyName && (c.target as any)?.name === entity,
            );
            if (!column) {
                throw new Error(`v4PricingSnapshotColumns: cannot find ${entity}.${propertyName}`);
            }
            return column;
        };
        for (const column of columns) {
            const exists = storage.columns.some(
                c =>
                    (c.target as any)?.name === column.entity &&
                    (c.options.name ?? c.propertyName) === column.name,
            );
            if (exists) {
                // Declared by the entity itself (a v4 server, or a column 3.9 already has).
                continue;
            }
            const base = known(column.entity, KNOWN_MONEY_COLUMNS[column.entity]);
            const options: ColumnOptions =
                column.kind === 'money'
                    ? {
                          ...base.options,
                          name: column.name,
                          nullable: true,
                          default: undefined,
                      }
                    : {
                          name: column.name,
                          nullable: true,
                          type: column.kind === 'json' ? 'simple-json' : 'varchar',
                      };
            storage.columns.push({
                target: base.target,
                propertyName: 'v4' + column.name[0].toUpperCase() + column.name.slice(1),
                mode: 'regular',
                options,
            });
        }
    };
}
