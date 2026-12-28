// Only a type: the upgrade previews, which the CLI bundles, call this function, and the values of
// the module use node:fs, which the bundle cannot load.
import type { CustomerPoolPreset } from '@vendure/common/lib/upgrade-steps';

import type { V3Channel } from './v3-channels';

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
            // The cases above are every preset
            throw new Error(
                `Unknown customer pool preset "${String(preset)}". Use one of: shared, per-channel, per-seller.`,
            );
    }
}
