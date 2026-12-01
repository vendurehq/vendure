import { PluginCommonModule } from '../plugin/plugin-common.module';
import { VendurePlugin } from '../plugin/vendure-plugin';

import { v4PricingSnapshotColumns } from './v4_0_order_pricing_snapshot_columns';
import { V4PricingStagedSurcharge } from './v4_0_order_pricing_staged_surcharge.entity';

/**
 * @description
 * Plan B for large shops upgrading to v4 (RFC OSS-1571, 6.8). Add this plugin to a **3.9** server
 * to create the v4 order pricing columns ({@link V4_ORDER_PRICING_COLUMNS}) and the staging table
 * for migration surcharges ({@link V4PricingStagedSurcharge}) ahead of the upgrade:
 *
 * ```ts
 * import { V4PricingSnapshotPlugin } from '\@vendure/core';
 *
 * export const config: VendureConfig = {
 *     // ...
 *     plugins: [V4PricingSnapshotPlugin],
 * };
 * ```
 *
 * Then generate and run a migration as usual. It only adds nullable columns, one index and one
 * table. 3.9 doesn't read any of them, so nothing about the running shop changes. A 3.9.x
 * pre-backfill can then fill them on the live database, and the v4 migration only backfills the
 * orders changed since.
 *
 * The plugin adds the {@link v4PricingSnapshotColumns} entity metadata modifier and registers the
 * staging entity. Remove it when upgrading to v4: the v4 entities declare the columns, and the v4
 * migration moves the staged data into place and drops the staging columns and table.
 *
 * @since 3.9.0
 * @docsCategory migration
 * @docsPage v4PricingSnapshotColumns
 */
@VendurePlugin({
    imports: [PluginCommonModule],
    entities: [V4PricingStagedSurcharge],
    configuration: config => {
        config.entityOptions.metadataModifiers = [
            ...(config.entityOptions.metadataModifiers ?? []),
            v4PricingSnapshotColumns(),
        ];
        return config;
    },
    compatibility: '>0.0.0',
})
export class V4PricingSnapshotPlugin {}
