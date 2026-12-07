import { log } from '@clack/prompts';
import type { ChannelsMigrationPreview } from '@vendure/core';

/** The preview runs outside the project's migration, so it can't call its poolForChannel. */
export const POOL_NOTE =
    'The pools are those without poolForChannel. If your migration passes poolForChannel to ' +
    'migrateChannelsFromV3(), its CustomerPools differ, and so do the role assignments of those pools.';

/**
 * The preview as lists, one line per count, so that it reads on a narrow terminal.
 */
export function formatChannelsMigrationPreview(preview: ChannelsMigrationPreview): string[] {
    const count = (n: number | null) => (n == null ? 'no v3 table' : String(n));
    const { before, after } = preview;
    const orders = Object.entries(after.ordersByStore);
    return [
        'Before (the v3 data):',
        `  Channels: ${before.channels}`,
        `  Orders: ${before.orders}`,
        `  Customers: ${before.customers}`,
        `  Product assignments: ${count(before.productAssignments)}`,
        `  Variant assignments: ${count(before.variantAssignments)}`,
        `  Collection assignments: ${count(before.collectionAssignments)}`,
        `  Prices: ${count(before.prices)}`,
        'After the migration:',
        `  Stores: ${after.stores}`,
        `  Markets: ${after.markets}`,
        `  SalesChannels: ${after.salesChannels}`,
        `  CustomerPools: ${preview.pools.join(', ')}`,
        `  Role assignments: ${count(preview.roleAssignments)}`,
        '  Orders by Store:',
        ...(orders.length ? orders.map(([code, n]) => `    ${code}: ${n}`) : ['    none']),
        'Channels:',
        ...preview.channels.map(c => `  ${c.code}: ${c.currencies.join(', ')} (pool ${c.pool})`),
        POOL_NOTE,
    ];
}

export function render(output: ChannelsMigrationPreview): void {
    log.info(formatChannelsMigrationPreview(output).join('\n'));
    log.message(
        'Nothing was changed. migrateChannelsFromV3() in the generated migration writes this, and checks ' +
            'the "After" counts. Run it with "npx vendure migrate run".',
    );
}
