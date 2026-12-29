import { getMetadataArgsStorage } from 'typeorm';
import { describe, expect, it } from 'vitest';

import { coreEntitiesMap } from '../entity/entities';
import { getMoneyColumnsFor } from '../entity/money.decorator';

import {
    OrderPricingSnapshotColumn,
    V4_ORDER_PRICING_SNAPSHOT_COLUMNS,
    V4_ORDER_PRICING_SNAPSHOT_INDICES,
} from './v4_0_order_pricing_snapshot_columns';

const { Order, OrderLine, ShippingLine, Surcharge, CancellationLine } = coreEntitiesMap;
const entities = { Order, OrderLine, ShippingLine, Surcharge, CancellationLine };

type EntityColumn = Omit<OrderPricingSnapshotColumn, 'role'>;

/** The money, json and varchar columns that an entity declares itself (not inherited ones). */
function columnsOf(entity: OrderPricingSnapshotColumn['entity']): EntityColumn[] {
    const target = entities[entity];
    const money = getMoneyColumnsFor(target).map(({ name, options }) => ({
        entity,
        name,
        kind: 'money' as const,
        nullable: options?.nullable ?? false,
        ...(options?.default !== undefined ? { default: options.default } : {}),
    }));
    const other = getMetadataArgsStorage()
        .columns.filter(column => column.target === target && column.mode === 'regular')
        .flatMap(({ propertyName, options }) => {
            const kind =
                options.type === 'simple-json'
                    ? ('json' as const)
                    : options.type === 'varchar' || options.type === String
                      ? ('varchar' as const)
                      : undefined;
            if (!kind) {
                return [];
            }
            return [
                {
                    entity,
                    name: propertyName,
                    kind,
                    nullable: options.nullable ?? false,
                    ...(options.default !== undefined ? { default: options.default as string | number } : {}),
                },
            ];
        });
    return [...money, ...other];
}

/**
 * The money, json and varchar columns of these entities that are not part of the snapshot list:
 * the price inputs and the columns that were there before the snapshot. `subTotal`, `shipping`,
 * `adjustments` and `taxLines` hold snapshot values too, but they are existing columns.
 */
const columnsOutsideTheList: Record<OrderPricingSnapshotColumn['entity'], string[]> = {
    Order: [
        'subTotal',
        'subTotalWithTax',
        'shipping',
        'shippingWithTax',
        'type',
        'code',
        'state',
        'shippingAddress',
        'billingAddress',
        'currencyCode',
        'taxCountryCode',
        // The tax target of each Seller's lines, as taxCountryCode is the shop's. Existing orders keep null.
        'sellerTaxTargets',
        // Not a price: the customer's refusals of strategy-owned lines. Existing orders keep null.
        'refusedPricingKeys',
        // Not a price: the details entered in a guest checkout. Existing orders keep null.
        'guestCustomerDetails',
    ],
    OrderLine: [
        'initialListPrice',
        'listPrice',
        'appliedPriceList',
        'adjustments',
        'taxLines',
        // Not a price: the reason of the last check of the line. Existing orders keep null.
        'notPurchasableReason',
    ],
    ShippingLine: ['listPrice', 'adjustments', 'taxLines', 'shippingOptionCode', 'shippingOptionName'],
    Surcharge: ['listPrice', 'description', 'sku', 'taxLines'],
    CancellationLine: ['price', 'priceWithTax'],
};

describe('V4_ORDER_PRICING_SNAPSHOT_COLUMNS', () => {
    it('every entry is a column of that kind and nullability on its entity', () => {
        for (const { role, ...entry } of V4_ORDER_PRICING_SNAPSHOT_COLUMNS) {
            const column = columnsOf(entry.entity).find(c => c.name === entry.name);
            expect(column, `${entry.entity}.${entry.name}`).toEqual(entry);
        }
    });

    it('every money, json and varchar column of the entities is in the list or a known input', () => {
        for (const entity of Object.keys(entities) as Array<OrderPricingSnapshotColumn['entity']>) {
            const listed = V4_ORDER_PRICING_SNAPSHOT_COLUMNS.filter(c => c.entity === entity).map(
                c => c.name,
            );
            const unlisted = columnsOf(entity)
                .map(c => c.name)
                .filter(name => !listed.includes(name) && !columnsOutsideTheList[entity].includes(name));
            expect(unlisted, entity).toEqual([]);
        }
    });

    it('lists each column once', () => {
        const keys = V4_ORDER_PRICING_SNAPSHOT_COLUMNS.map(c => `${c.entity}.${c.name}`);
        expect(new Set(keys).size).toBe(keys.length);
    });

    it('every index is declared on its entity', () => {
        for (const index of V4_ORDER_PRICING_SNAPSHOT_INDICES) {
            const declared = getMetadataArgsStorage().indices.filter(
                i => i.target === entities[index.entity],
            );
            expect(
                declared.some(
                    i =>
                        JSON.stringify(i.columns) === JSON.stringify(index.columns) &&
                        !!i.unique === index.unique,
                ),
                `${index.entity} (${index.columns.join(', ')})`,
            ).toBe(true);
        }
    });
});
