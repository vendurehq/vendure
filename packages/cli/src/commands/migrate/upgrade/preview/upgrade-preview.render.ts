import { log } from '@clack/prompts';
import type { ChannelsMigrationPreview, ChannelsMigrationReport } from '@vendure/core';

import type { Finding } from '../preflight.js';

import type { UpgradePreviewOutput } from './upgrade-preview.schema.js';

type Previews = UpgradePreviewOutput['previews'];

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
            review.poolConflicts ? '  none' : '  none: every Store is on the shared pool',
        ),
    ];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The role assignment preview as lines. */
export function formatRoleAssignments(preview: NonNullable<Previews['roleAssignments']>): string[] {
    const grants = preview.defaultChannelGrants;
    const lines = [
        `Role assignments written: ${preview.migration.assignmentCount}, for ${plural(preview.migration.userCount, 'User')}`,
        `  Administrators and API keys: ${plural(preview.administrators.userCount, 'User')} (${preview.administrators.superAdminCount} SuperAdmin), ${plural(preview.administrators.assignmentCount, 'assignment')}`,
        `  Customers with other Roles: ${plural(preview.customersWithRoles.userCount, 'User')}, ${plural(preview.customersWithRoles.assignmentCount, 'assignment')}`,
        ...preview.customersWithRoles.roles.map(r => `    ${r.roleCode}: ${plural(r.holderCount, 'holder')}`),
        `Grants on the default Channel (${grants.defaultChannelAssignments === 'global' ? "'global': in every Store" : "'store': in the default Store"}): ${grants.assignmentCount}`,
        ...grants.users.map(u => `  ${u.identifier}: ${u.roleCodes.join(', ')}`),
        `Customers losing access to a Channel: ${preview.customersLosingAccess}`,
        ...preview.customerChannelChanges
            .filter(c => c.customersLosingAccess || c.customersGainingAccess)
            .map(
                c => `  ${c.channelCode}: ${c.customersLosingAccess} lose, ${c.customersGainingAccess} gain`,
            ),
    ];
    if (preview.customerRoleDroppedPermissions.length) {
        lines.push(
            `Permissions of the Customer role that Customers lose: ${preview.customerRoleDroppedPermissions.join(', ')}`,
        );
    }
    if (preview.rolesBecomingGlobal.length) {
        lines.push(
            'Roles of several Channels, which become global Roles:',
            ...preview.rolesBecomingGlobal.map(r => `  ${r.roleCode}: ${r.channelCodes.join(', ')}`),
        );
    }
    if (preview.rolesWithoutChannels.length) {
        lines.push(
            'Roles of no Channel, whose holdings disappear (they granted nothing):',
            ...preview.rolesWithoutChannels.map(r => `  ${r.roleCode}: ${plural(r.holderCount, 'holder')}`),
        );
    }
    if (preview.storeRolesWithGlobalOnlyPermissions.length) {
        lines.push(
            'Store Roles with permissions which apply only globally:',
            ...preview.storeRolesWithGlobalOnlyPermissions.map(
                r => `  ${r.roleCode} (${r.channelCode}): ${r.permissions.join(', ')}`,
            ),
        );
    }
    return lines;
}

/** The previews other than those of the Channels and the role assignments, as lines. */
export function formatOtherPreviews(previews: Previews): string[] {
    const lines: string[] = [];
    if (previews.slugConflicts) {
        lines.push(
            'Slug conflicts:',
            ...(previews.slugConflicts.length
                ? previews.slugConflicts.map(
                      c =>
                          `  ${c.entity} "${c.slug}" (${c.languageCode}) in ${c.isGlobal ? 'global entities' : c.channelCodes.join(', ')}: ids ${c.entityIds.join(', ')}`,
                  )
                : ['  none']),
        );
    }
    if (previews.timestamptz) {
        const t = previews.timestamptz;
        lines.push(
            `timestamp columns to convert to timestamptz: ${t.columns.length} (session timezone ${t.sessionTimezone})`,
            ...t.offsetByMonth.map(
                m =>
                    `  ${m.month}: ${m.conclusive ? `${m.hours}h` : 'inconclusive'} between the process and the session timezone (${plural(m.orders, 'Order')})`,
            ),
        );
    }
    if (previews.orderPricing) {
        const p = previews.orderPricing;
        lines.push(
            `Order pricing: ${plural(p.orders, 'Order')} to convert`,
            `  3.8 migration: ${p.v38.ran ? 'ran' : 'not run'}, order lines rescaled before 3.8: ${p.v38.rescaledLines}`,
            `  3.9 quote columns: ${p.v39QuoteColumns ? 'yes' : 'no'}`,
            `  v4 upgrade plugin: ${
                p.upgradePlugin.layout
                    ? `layout ${p.upgradePlugin.layout}, ${plural(p.upgradePlugin.stagedOrders, 'Order')} converted already`
                    : p.upgradePlugin.missing.length
                      ? `incomplete, missing ${p.upgradePlugin.missing.join(', ')}`
                      : 'not installed'
            }`,
        );
    }
    if (previews.stockSettings) {
        const { trackInventory, outOfStockThreshold } = previews.stockSettings;
        const setting = (
            name: string,
            s: {
                globalValue?: boolean | number;
                channelsToOverwrite: Array<{ code: string; value: boolean | number }>;
            },
        ) => [
            `  ${name}: ${s.globalValue === undefined ? 'copied already' : `${String(s.globalValue)} in every Channel`}`,
            ...s.channelsToOverwrite.map(c => `    overwrites ${c.code}: ${String(c.value)}`),
        ];
        lines.push(
            'Stock settings which move to the Channels:',
            ...setting('trackInventory', trackInventory),
            ...setting('outOfStockThreshold', outOfStockThreshold),
        );
    }
    return lines;
}

function formatFinding(finding: Finding): string[] {
    return [
        `  [${finding.severity}] ${finding.code}: ${finding.message}`,
        ...(finding.fix ? [`    Fix: ${finding.fix.description}`] : []),
        ...(finding.docs ? [`    See ${finding.docs}`] : []),
    ];
}

/** The findings, the comparison and the files, as lines. */
export function formatSummary(output: UpgradePreviewOutput): string[] {
    const lines: string[] = [];
    if (output.findings.length) {
        lines.push('Findings:', ...output.findings.flatMap(formatFinding));
    }
    if (output.comparison) {
        const c = output.comparison;
        lines.push(
            c.matches ? `The counts match those of ${c.file}.` : `The counts differ from those of ${c.file}:`,
            ...c.differences.map(d => `  ${d.count}: ${d.saved} saved, ${d.current} now`),
        );
    }
    lines.push(
        output.decisions.exists
            ? `Decisions: ${output.decisions.file}`
            : `Decisions: none yet (${output.decisions.file} does not exist)`,
    );
    if (output.outputFile) {
        lines.push(`Saved to ${output.outputFile}`);
    }
    return lines;
}

export function render(output: UpgradePreviewOutput): void {
    const { previews } = output;
    if (previews.channels) {
        log.info(formatChannelsMigrationPreview(previews.channels).join('\n'));
        log.info(formatChannelsMigrationReport(previews.channels.report).join('\n'));
    }
    if (previews.roleAssignments) {
        log.info(formatRoleAssignments(previews.roleAssignments).join('\n'));
    }
    const other = formatOtherPreviews(previews);
    if (other.length) {
        log.info(other.join('\n'));
    }
    const blocked =
        output.findings.some(f => f.severity === 'blocker' || f.severity === 'decision') ||
        output.comparison?.matches === false;
    (blocked ? log.warn : log.info)(formatSummary(output).join('\n'));
    log.message('Nothing was changed. The preview only reads the database.');
}

/** A preview that needs a decision is complete otherwise, so it is printed before the needs. */
export const renderIncomplete = render;
