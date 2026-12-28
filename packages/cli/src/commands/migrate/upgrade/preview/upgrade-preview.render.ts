import { log } from '@clack/prompts';
import type { ChannelsMigrationPreview, ChannelsMigrationReport } from '@vendure/core/upgrade';

import { formatPluginEntities } from '../plugin-entities.js';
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
            review.poolConflicts
                ? '  none'
                : '  none: without customerPools, every Store is on the shared pool. A poolForChannel of your ' +
                      'own in the migration makes other pools, which the preview cannot show',
        ),
        ...section(
            '  Plugin entity rows in no Channel:',
            review.entityRowsInNoChannel.map(formatRowsInNoChannel),
            '  none',
        ),
    ];
}

/** What the migration does with a row in no Channel, by the v4 shape of its entity. */
const IN_NO_CHANNEL = {
    StoreRecord: 'they get no Store',
    StoreAware: 'they are assigned to no Store',
    Owned: 'they are global',
    PoolScoped: 'they get the CustomerPool of the default Store',
};

type RowsInNoChannel = NonNullable<Previews['channels']>['report']['review']['entityRowsInNoChannel'][number];

function formatRowsInNoChannel({ entity, shape, rows, sampleIds }: RowsInNoChannel): string {
    return rows === null
        ? `    ${entity} (${shape}): not counted, as the join table has no foreign key to the table of the entity`
        : `    ${entity} (${shape}): ${plural(rows, 'row')}, ${IN_NO_CHANNEL[shape]} (ids ${formatSampleIds(sampleIds, rows)})`;
}

/** The ids of a sample of the rows, and whether there are more. */
export function formatSampleIds(sampleIds: string[], rows: number): string {
    return `${sampleIds.join(', ')}${rows > sampleIds.length ? ', …' : ''}`;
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
    return [
        ...(previews.slugConflicts ? formatSlugConflicts(previews.slugConflicts) : []),
        ...(previews.timestamptz ? formatTimestamptz(previews.timestamptz) : []),
        ...(previews.orderPricing ? formatOrderPricing(previews.orderPricing) : []),
        ...(previews.stockSettings ? formatStockSettings(previews.stockSettings) : []),
        ...(previews.pluginSteps?.length ? formatPluginSteps(previews.pluginSteps) : []),
    ];
}

function formatPluginSteps(steps: NonNullable<Previews['pluginSteps']>): string[] {
    return [
        'Upgrade steps of the plugins:',
        ...steps.map(
            s => `  ${s.phase}: ${s.package} ${s.export}: ` + (s.summary ?? s.description ?? 'no preview'),
        ),
    ];
}

function formatSlugConflicts(conflicts: NonNullable<Previews['slugConflicts']>): string[] {
    const where = (c: (typeof conflicts)[number]) =>
        c.isGlobal ? 'global entities' : c.channelCodes.join(', ');
    return [
        'Slug conflicts:',
        ...(conflicts.length
            ? conflicts.map(
                  c =>
                      `  ${c.entity} "${c.slug}" (${c.languageCode}) in ${where(c)}: ids ${c.entityIds.join(', ')}`,
              )
            : ['  none']),
    ];
}

function formatTimestamptz(t: NonNullable<Previews['timestamptz']>): string[] {
    return [
        `timestamp columns to convert to timestamptz: ${t.columns.length} (session timezone ${t.sessionTimezone}, timezone of this process ${t.processTimezone})`,
        ...t.offsetByMonth.map(m => {
            const offset = m.conclusive ? `${m.hours}h` : 'inconclusive';
            return `  ${m.month}: ${offset} between the process and the session timezone (${plural(m.orders, 'Order')})`;
        }),
    ];
}

/** The rows that belong to no Order, such as `2 order lines, 1 shipping line`, or an empty string. */
export function formatDetachedRows(rows: {
    detachedOrderLines: number;
    detachedShippingLines: number;
    detachedSurcharges: number;
}): string {
    return [
        rows.detachedOrderLines ? plural(rows.detachedOrderLines, 'order line') : '',
        rows.detachedShippingLines ? plural(rows.detachedShippingLines, 'shipping line') : '',
        rows.detachedSurcharges ? plural(rows.detachedSurcharges, 'surcharge') : '',
    ]
        .filter(Boolean)
        .join(', ');
}

function formatOrderPricing(p: NonNullable<Previews['orderPricing']>): string[] {
    let plugin = 'not installed';
    if (p.upgradePlugin.layout) {
        const staged = plural(p.upgradePlugin.stagedOrders, 'Order');
        plugin = `layout ${p.upgradePlugin.layout}, ${staged} converted already`;
    } else if (p.upgradePlugin.missing.length) {
        plugin = `incomplete, missing ${p.upgradePlugin.missing.join(', ')}`;
    }
    const detached = formatDetachedRows(p);
    return [
        `Order pricing: ${plural(p.orders, 'Order')} to convert`,
        ...(detached ? [`  rows of no Order, kept and also converted: ${detached}`] : []),
        `  3.8 migration: ${p.v38.ran ? 'ran' : 'not run'}, order lines rescaled before 3.8: ${p.v38.rescaledLines}`,
        `  3.9 quote columns: ${p.v39QuoteColumns ? 'yes' : 'no'}`,
        `  v4 upgrade plugin: ${plugin}`,
    ];
}

function formatStockSettings(settings: NonNullable<Previews['stockSettings']>): string[] {
    const setting = (
        name: string,
        s: {
            globalValue?: boolean | number;
            channelsToOverwrite: Array<{ code: string; value: boolean | number }>;
        },
    ) => {
        const value =
            s.globalValue === undefined ? 'copied already' : `${String(s.globalValue)} in every Channel`;
        return [
            `  ${name}: ${value}`,
            ...s.channelsToOverwrite.map(c => `    overwrites ${c.code}: ${String(c.value)}`),
        ];
    };
    return [
        'Stock settings which move to the Channels:',
        ...setting('trackInventory', settings.trackInventory),
        ...setting('outOfStockThreshold', settings.outOfStockThreshold),
    ];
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
    const lines: string[] = [...formatPluginEntities(output.pluginEntities)];
    if (output.findings.length) {
        lines.push('Findings:', ...output.findings.flatMap(formatFinding));
    }
    if (output.comparison) {
        const c = output.comparison;
        const value = (n: number | null) => (n === null ? 'none' : String(n));
        let heading = `The counts differ from those of ${c.file}:`;
        if (c.compared === 0) {
            heading = `Nothing was compared: this preview and ${c.file} share no section.`;
        } else if (c.matches) {
            heading = `The counts match those of ${c.file}.`;
        }
        lines.push(
            heading,
            ...c.differences.map(d => `  ${d.count}: ${value(d.saved)} saved, ${value(d.current)} now`),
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
