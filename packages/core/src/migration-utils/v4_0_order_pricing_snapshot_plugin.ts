import { VendurePlugin } from '../plugin/vendure-plugin';

import { v4PricingSnapshotColumns } from './v4_0_order_pricing_snapshot_columns';
import { V4PricingStagedSurcharge } from './v4_0_order_pricing_staged_surcharge.entity';

// Plan B of the v4 order pricing upgrade (Linear OSS-1818, RFC OSS-1571 section 6.8).
/**
 * @description
 * Creates the v4 order pricing columns on a 3.x database ahead of the v4 upgrade, so a large shop
 * can fill them while it keeps running and the upgrade itself takes less time. Add it to a 3.x
 * server:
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
 * Then generate and run a migration as usual. It adds the nullable columns of
 * {@link V4_ORDER_PRICING_COLUMNS}, one unique index on `order_line` and the staging table of
 * {@link V4PricingStagedSurcharge}. 3.x doesn't read any of them, so nothing about the running shop
 * changes.
 *
 * On Postgres, `CREATE UNIQUE INDEX` blocks writes to `order_line` while the index builds. On a
 * large shop, edit the generated migration to use `CREATE UNIQUE INDEX CONCURRENTLY` (and run that
 * statement outside a transaction), so orders can still be placed meanwhile.
 *
 * The plugin adds the {@link v4PricingSnapshotColumns} entity metadata modifier and registers the
 * staging entity. It works on 3.x only, and a v4 server refuses to start with it: remove it when
 * upgrading. The v4 entities declare the columns, and the v4 migration moves the staged values into
 * place and drops the staging columns and table.
 *
 * @since 3.9.0
 * @docsCategory migration
 * @docsPage v4PricingSnapshotColumns
 */
@VendurePlugin({
    entities: [V4PricingStagedSurcharge],
    configuration: config => {
        config.entityOptions.metadataModifiers = [
            ...(config.entityOptions.metadataModifiers ?? []),
            v4PricingSnapshotColumns(),
        ];
        return config;
    },
    compatibility: '^3.0.0',
})
export class V4PricingSnapshotPlugin {}
