/**
 * @description
 * The core entity whose table holds a staging column. The v4 `CancellationLine` columns are on
 * `OrderLineReference`, whose table `order_line_reference` holds every kind of line reference; 3.x
 * before 3.9 has no `CancellationLine` entity.
 *
 * @docsCategory core plugins/V4-UpgradePlugin
 * @docsPage Layouts
 */
export type V4StagingEntity = 'Order' | 'OrderLine' | 'ShippingLine' | 'Surcharge' | 'OrderLineReference';

/**
 * @description
 * The kind of a staging column. `money` columns use the column options of the configured
 * MoneyStrategy, `json` columns are `simple-json` and `varchar` columns hold a string.
 *
 * @docsCategory core plugins/V4-UpgradePlugin
 * @docsPage Layouts
 */
export type V4StagingColumnKind = 'money' | 'json' | 'varchar';

/**
 * @description
 * A column that the plugin adds. It is nullable and has no database default.
 *
 * @docsCategory core plugins/V4-UpgradePlugin
 * @docsPage Layouts
 */
export interface V4StagingColumn {
    entity: V4StagingEntity;
    /**
     * The property name: `v4` followed by `v4Name` (`v4Total`). The database column name comes from
     * the configured naming strategy, as for any other property.
     */
    propertyName: string;
    /** The v4 property that the column becomes. */
    v4Name: string;
    kind: V4StagingColumnKind;
    /**
     * True when 3.x has a column named `v4Name` on the same table. The v4 upgrade drops it before it
     * renames the staging column.
     */
    replacesV3Column: boolean;
}

/**
 * @description
 * An index that the plugin adds. `columns` are property names, as in `@Index()`. The name is fixed,
 * so it doesn't change when the v4 upgrade renames the columns.
 *
 * @docsCategory core plugins/V4-UpgradePlugin
 * @docsPage Layouts
 */
export interface V4StagingIndex {
    entity: V4StagingEntity;
    name: string;
    columns: string[];
    unique: boolean;
}

/**
 * @description
 * A table that the plugin adds.
 *
 * @docsCategory core plugins/V4-UpgradePlugin
 * @docsPage Layouts
 */
export type V4UpgradeTable = 'v4_staged_surcharge' | 'v4_upgrade_state';

/**
 * @description
 * A set of staging columns, indices and tables. Each published layout is fixed: a later layout adds
 * to it and never changes it, so the v4 upgrade can tell from the columns of a database which
 * layout it has.
 *
 * @docsCategory core plugins/V4-UpgradePlugin
 * @docsPage Layouts
 */
export interface V4UpgradeLayout {
    version: number;
    columns: readonly V4StagingColumn[];
    indices: readonly V4StagingIndex[];
    /** The tables of the entities that the plugin registers for this layout. */
    tables: readonly V4UpgradeTable[];
}
