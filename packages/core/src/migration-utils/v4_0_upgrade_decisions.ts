import type { UpgradeStepDecisions } from '@vendure/common/lib/upgrade-steps';

import type { V3Channel } from './v3-channels';
import type { PluginEntityMapping } from './v4_0_channels';
import type { DefaultChannelAssignments } from './v4_0_role_assignments';
import type { SellerChannelKind } from './v4_0_seller_channels';

/**
 * @description
 * How the Customers of a v3 database are split into CustomerPools, as a preset of the
 * `poolForChannel` option of {@link migrateChannelsFromV3}:
 *
 * - `shared`: every Store is on one pool, so all Customers stay one customer base, as in v3. The
 *   migration gets no `poolForChannel`.
 * - `per-channel`: each Channel's Store gets its own pool, named by the Channel's code.
 * - `per-seller`: the Stores of the Channels of one Seller share a pool, named `seller-<id>`. A
 *   Channel without a Seller gets a pool of its own, named `channel-<code>`, so that it cannot share
 *   the name of a Seller's pool.
 *
 * @docsCategory migration
 * @docsPage V4UpgradeDecisions
 * @since 4.0.0
 */
export type CustomerPoolPreset = 'shared' | 'per-channel' | 'per-seller';

/**
 * @description
 * The decisions of a v3 to v4 upgrade, from `vendure-v4-upgrade.json` in the project root. The
 * generated migrations of a v3 database pass them to the data migration helpers as literal
 * options. Every key is optional: a missing key keeps the default of the helper.
 *
 * @docsCategory migration
 * @docsPage V4UpgradeDecisions
 * @docsWeight 0
 * @since 4.0.0
 */
export interface V4UpgradeDecisions {
    /**
     * @description
     * The CustomerPools of the Stores. For any other split, edit the `poolForChannel` option in
     * the generated `3-data` migration.
     *
     * @default 'shared'
     */
    customerPools?: CustomerPoolPreset;
    /**
     * @description
     * Where the role grants on the default Channel go. See {@link migrateRoleAssignmentData}.
     */
    defaultChannelAssignments?: DefaultChannelAssignments;
    /**
     * @description
     * Whether Customers shop in the default Channel. See {@link migrateCustomersToPools}.
     */
    defaultChannelIsStorefront?: boolean;
    /**
     * @description
     * The kind of a Channel by its code, instead of the detected one. See
     * {@link detectSellerChannels}.
     */
    sellerChannels?: Record<string, SellerChannelKind>;
    /**
     * @description
     * The v4 shape of each plugin entity which was `ChannelAware` in v3. Without it, the content
     * of `vendure-v4-entities.json` is used.
     */
    entities?: PluginEntityMapping;
    /**
     * @description
     * Which orders were imported from another platform. `none`: no order was imported. For a
     * rule, such as a custom field, edit the `isImportedOrder` option in the generated order
     * pricing backfill migration. See {@link backfillOrderPricingSnapshot}.
     */
    importedOrders?: 'none';
    /**
     * @description
     * Whether the Vendure 3.8 migration `rescaleOrderLinePromotionAdjustments()` ran on this
     * database. See {@link backfillOrderPricingSnapshot}.
     */
    v38RescaleRan?: boolean;
    /**
     * @description
     * A rolling deployment, in which v3 servers keep serving anonymous catalog reads and search
     * while the database is migrated. Writes by v3 servers are not supported, v3 workers must be
     * stopped before the migrations run, and rolling back means restoring the backup. The
     * generated migrations keep the v3 tables, and a later migration removes them once the last v3
     * server has stopped.
     *
     * @default false
     */
    rolling?: boolean;
    /**
     * @description
     * Options of the upgrade steps that plugin packages declare in their package.json, by the
     * name of the package and the export of the step, such as
     * `{ "@acme/quotes-plugin": { "migrateQuoteOwners": { "batchSize": 100 } } }`. They override
     * the options of the declaration, key by key.
     */
    pluginSteps?: UpgradeStepDecisions;
}

/**
 * @description
 * The `poolForChannel` function of a {@link CustomerPoolPreset}, or `undefined` for `shared`.
 * The migration which `vendure migrate generate` writes calls it, and so does the preview, so
 * both predict the same pools.
 *
 * @docsCategory migration
 * @docsPage V4UpgradeDecisions
 * @since 4.0.0
 */
export function customerPoolPreset(preset: CustomerPoolPreset): ((channel: V3Channel) => string) | undefined {
    switch (preset) {
        case 'shared':
            return undefined;
        case 'per-channel':
            return channel => channel.code;
        case 'per-seller':
            // A Channel without a Seller gets a pool of its own. The prefix keeps a Channel coded
            // "seller-2" off the pool of Seller 2.
            return channel =>
                channel.sellerId != null ? `seller-${String(channel.sellerId)}` : `channel-${channel.code}`;
        default:
            throw new Error(
                `Unknown customer pool preset "${String(preset)}". Use one of: ${CUSTOMER_POOL_PRESETS.join(', ')}.`,
            );
    }
}

/** @internal */
export const CUSTOMER_POOL_PRESETS: readonly CustomerPoolPreset[] = ['shared', 'per-channel', 'per-seller'];
