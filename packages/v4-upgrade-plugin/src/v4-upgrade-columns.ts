import {
    EntityMetadataModifier,
    Order,
    OrderLine,
    OrderLineReference,
    ShippingLine,
    Surcharge,
} from '@vendure/core';
import { ColumnOptions } from 'typeorm';
import { MetadataArgsStorage } from 'typeorm/metadata-args/MetadataArgsStorage';

import { V4StagingEntity, V4UpgradeLayout } from './layouts/types';

// TypeORM metadata targets are typed as `Function`.
// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
const ENTITY_CLASSES: Record<V4StagingEntity, Function> = {
    Order,
    OrderLine,
    ShippingLine,
    Surcharge,
    OrderLineReference,
};

/**
 * @description
 * An {@link EntityMetadataModifier} that declares the columns and indices of a layout on the core
 * entities, as nullable columns without a database default. Money columns copy the options of
 * `Order.subTotal`, which carry the column type of the configured MoneyStrategy.
 *
 * It skips a column or index that is already declared, so it can run more than once.
 * {@link V4UpgradePlugin} adds it; use the plugin rather than this modifier.
 *
 * @docsCategory core plugins/V4-UpgradePlugin
 * @docsPage Layouts
 */
export function v4UpgradeColumns(layout: V4UpgradeLayout): EntityMetadataModifier {
    return (storage: MetadataArgsStorage) => {
        const moneyColumn = storage.columns.find(c => c.target === Order && c.propertyName === 'subTotal');
        if (!moneyColumn) {
            throw new Error('V4UpgradePlugin: cannot find the Order.subTotal column');
        }
        for (const column of layout.columns) {
            const target = ENTITY_CLASSES[column.entity];
            if (storage.columns.some(c => c.target === target && c.propertyName === column.propertyName)) {
                continue;
            }
            const options: ColumnOptions =
                column.kind === 'money'
                    ? { ...moneyColumn.options, nullable: true, default: undefined }
                    : { type: column.kind === 'json' ? 'simple-json' : 'varchar', nullable: true };
            storage.columns.push({ target, propertyName: column.propertyName, mode: 'regular', options });
        }
        for (const index of layout.indices) {
            const target = ENTITY_CLASSES[index.entity];
            if (!storage.indices.some(i => i.target === target && i.name === index.name)) {
                storage.indices.push({
                    target,
                    name: index.name,
                    columns: [...index.columns],
                    unique: index.unique,
                });
            }
        }
    };
}
