import { log } from '@clack/prompts';
import type { ChannelsMigrationPreview, ChannelsMigrationReport } from '@vendure/core';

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
        `  Seller Listings: ${count(after.sellerListings)}`,
        `  CustomerPools: ${preview.pools.join(', ')}`,
        `  Role assignments: ${count(preview.roleAssignments)}`,
        '  Orders by Store:',
        ...(orders.length ? orders.map(([code, n]) => `    ${code}: ${n}`) : ['    none']),
        'Seller detection:',
        ...(preview.sellerChannels.length
            ? preview.sellerChannels.flatMap(formatSellerChannel)
            : ['  no Channel besides the default Channel']),
        'Channels:',
        ...preview.channels.map(c => `  ${c.code}: ${c.currencies.join(', ')} (pool ${c.pool})`),
        POOL_NOTE,
    ];
}

const KIND_NAMES = { store: 'Store', seller: 'Seller', 'seller-and-store': 'Seller + Store' } as const;

function formatSellerChannel(channel: ChannelsMigrationPreview['sellerChannels'][number]): string[] {
    const kind =
        channel.kind === channel.detectedKind
            ? KIND_NAMES[channel.kind]
            : `${KIND_NAMES[channel.kind]} (set by an override; detected: ${KIND_NAMES[channel.detectedKind]})`;
    const s = channel.signals;
    return [
        `  ${channel.code}: ${kind}`,
        ...(s
            ? [
                  `    own Seller: ${s.ownSeller ? 'yes' : 'no'}`,
                  `    variants: ${s.variants}, each in this Channel and the default Channel only: ${
                      s.twoChannelShape ? 'yes' : 'no'
                  }`,
                  `    seller Orders: ${s.sellerOrders}, storefront Orders: ${s.storefrontOrders}`,
                  `    Customers of its own: ${s.ownCustomers}`,
              ]
            : ['    recorded by an earlier run']),
    ];
}

const PATTERN_NAMES: Record<ChannelsMigrationReport['patterns'][number]['kind'], string> = {
    regions: 'Regions of one brand',
    touchpoints: 'Touchpoints',
    b2bSegments: 'B2B segments',
    b2bSegmentsWithOtherProducts: 'B2B segments with other products',
    branches: 'Branches',
    tenants: 'Tenants',
    marketplace: 'Marketplace Sellers',
};

/**
 * The report as lists: the detected patterns with their suggestions, then the items to review.
 * A section with nothing to review says so in one line.
 */
export function formatChannelsMigrationReport(report: ChannelsMigrationReport): string[] {
    const { review } = report;
    const section = (title: string, lines: string[], none: string) => [
        title,
        ...(lines.length ? lines : [`  ${none}`]),
    ];
    const admins = review.defaultChannelAdmins;
    return [
        ...section(
            'Detected patterns (suggestions only: the migration makes every Channel a Store or a Seller):',
            report.patterns.flatMap(p => [
                `  ${PATTERN_NAMES[p.kind]}: ${p.channelCodes.join(', ')}`,
                ...p.signals.map(signal => `    ${signal}`),
                `    Suggestion: ${p.suggestion}`,
            ]),
            'none',
        ),
        'To review:',
        ...section(
            admins
                ? `  Administrators with grants on the default Channel (${
                      admins.defaultChannelAssignments === 'global'
                          ? "'global': they get the same grants in every Store"
                          : "'store': their grants stay in the default Store"
                  }):`
                : '  Administrators with grants on the default Channel:',
            admins ? admins.users.map(u => `    ${u.identifier}: ${u.roleCodes.join(', ')}`) : [],
            admins ? '  none' : '  the v3 role tables are gone',
        ),
        ...section(
            '  Store Roles with permissions which apply only globally:',
            (review.storeRolesWithGlobalOnlyPermissions ?? []).map(
                r => `    ${r.roleCode} (${r.channelCode}): ${r.permissions.join(', ')}`,
            ),
            '  none',
        ),
        ...section(
            '  StockLocations which several Stores use (the owner can be changed):',
            review.sharedStockLocations.map(
                l => `    ${l.name}: owned by ${l.ownerChannelCode}, used by ${l.channelCodes.join(', ')}`,
            ),
            '  none',
        ),
        ...section(
            '  Promotions, ShippingMethods and PaymentMethods which are copied to other Stores:',
            review.methodCopies.map(
                m =>
                    `    ${m.entity} ${m.name}: kept in ${m.ownerChannelCode}, copied to ${m.copyChannelCodes.join(', ')}`,
            ),
            '  none',
        ),
        ...section(
            '  Slug conflicts:',
            review.slugConflicts.map(
                c =>
                    `    ${c.entity} "${c.slug}" (${c.languageCode}) in ${c.isGlobal ? 'global entities' : c.channelCodes.join(', ')}: ids ${c.entityIds.join(', ')}`,
            ),
            '  none',
        ),
        ...section(
            '  SKU conflicts:',
            review.skuConflicts.map(
                c => `    "${c.sku}" in ${c.owner}: variant ids ${c.variantIds.join(', ')}`,
            ),
            '  none',
        ),
        ...section(
            '  Plugin entity rows whose Channels are on two CustomerPools (left as they are):',
            (review.poolConflicts ?? []).map(c => `    ${c.entity} ${c.id}: ${c.pools.join(', ')}`),
            // The command can't call the project's poolForChannel, so it can't tell
            review.poolConflicts ? '  none' : '  unknown: they depend on poolForChannel (see the note above)',
        ),
    ];
}

export function render(output: ChannelsMigrationPreview & { report: ChannelsMigrationReport }): void {
    log.info(formatChannelsMigrationPreview(output).join('\n'));
    log.info(formatChannelsMigrationReport(output.report).join('\n'));
    log.message(
        'Nothing was changed. migrateChannelsFromV3() in the generated migration writes this, and checks ' +
            'the "After" counts. Run it with "npx vendure migrate run".',
    );
}
