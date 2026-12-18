import { PluginCommonModule, Type, VENDURE_VERSION, VendurePlugin } from '@vendure/core';

import { V4StagedSurcharge } from './entities/v4-staged-surcharge.entity';
import { V4UpgradeState } from './entities/v4-upgrade-state.entity';
import { getV4UpgradeLayout, V4_UPGRADE_LATEST_LAYOUT } from './layouts/layouts';
import { V4UpgradeTable } from './layouts/types';
import { v4UpgradeColumns } from './v4-upgrade-columns';

/**
 * @description
 * The options of {@link V4UpgradePlugin}.
 *
 * @docsCategory core plugins/V4-UpgradePlugin
 */
export interface V4UpgradePluginOptions {
    /**
     * @description
     * The layout to create. Most shops leave this unset. Set it only to keep a database on an
     * earlier layout after a version of the plugin that adds a new one.
     *
     * @default the latest layout
     */
    layout?: number;
}

const TABLE_ENTITIES: Record<V4UpgradeTable, Type<any>> = {
    v4_staged_surcharge: V4StagedSurcharge,
    v4_upgrade_state: V4UpgradeState,
};

/**
 * @description
 * Prepares a Vendure 3.7+ database for the upgrade to v4, so that a large shop can do the slow part
 * while v3 keeps running, and the upgrade itself takes seconds.
 *
 * The plugin adds the columns that v4 stores the order prices in, under staging names that start
 * with `v4` (`order.v4Total`), plus two tables. v3 doesn't read any of them, and the plugin changes
 * no v3 column, so nothing about the running shop changes. The v4 upgrade recognises the layout and
 * renames the columns into place.
 *
 * ## Installation
 *
 * `npm install @vendure/v4-upgrade-plugin`
 *
 * ```ts
 * import { V4UpgradePlugin } from '\@vendure/v4-upgrade-plugin';
 *
 * export const config: VendureConfig = {
 *     // ...
 *     plugins: [V4UpgradePlugin],
 * };
 * ```
 *
 * Then generate and run a migration as usual.
 *
 * On Postgres, `CREATE UNIQUE INDEX` blocks writes to `order_line` while the index builds. On a
 * large shop, edit the generated migration to use `CREATE UNIQUE INDEX CONCURRENTLY` (and run that
 * statement outside a transaction), so orders can still be placed meanwhile.
 *
 * ## Filling the prices before the upgrade
 *
 * On Vendure 3.9, {@link preBackfillOrderPricingSnapshot} fills the staging columns from the
 * stored v3 values while the shop runs, so that the v4 migration only fills the orders that changed
 * since. Run it from a script, as often as you like, ideally once more just before the upgrade.
 * See [Preparing the order prices for v4](/developer-guide/updating/preparing-the-order-prices-for-v4)
 * for the steps.
 *
 * The plugin works on Vendure 3.7 and later 3.x versions. A v4 server refuses to start with it:
 * remove it when you upgrade.
 *
 * @docsCategory core plugins/V4-UpgradePlugin
 * @docsPage V4-UpgradePlugin
 */
@VendurePlugin({
    imports: [PluginCommonModule],
    entities: () => getV4UpgradeLayout(V4UpgradePlugin.options.layout).tables.map(t => TABLE_ENTITIES[t]),
    configuration: config => {
        assertV3(VENDURE_VERSION);
        const layout = getV4UpgradeLayout(V4UpgradePlugin.options.layout);
        config.entityOptions.metadataModifiers = [
            ...(config.entityOptions.metadataModifiers ?? []),
            v4UpgradeColumns(layout),
        ];
        return config;
    },
    // `-0` so that v4 pre-releases are out of range too.
    compatibility: '>=3.7.0 <4.0.0-0',
})
export class V4UpgradePlugin {
    static options: Required<V4UpgradePluginOptions> = { layout: V4_UPGRADE_LATEST_LAYOUT };

    static init(options: V4UpgradePluginOptions = {}): Type<V4UpgradePlugin> {
        this.options = { layout: options.layout ?? V4_UPGRADE_LATEST_LAYOUT };
        return V4UpgradePlugin;
    }
}

/**
 * The compatibility range isn't checked by `runMigrations()` and can be ignored at bootstrap, so
 * refuse v4 here as well.
 */
export function assertV3(version: string): void {
    const major = Number(version.split('.')[0]);
    if (major !== 3) {
        throw new Error(
            `V4UpgradePlugin prepares a Vendure 3.x database for v4, and doesn't run on Vendure ${version}. Remove it from the plugins.`,
        );
    }
}
