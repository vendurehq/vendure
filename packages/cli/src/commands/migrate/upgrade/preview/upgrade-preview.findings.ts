import type { PersonNeed } from '@vendure/common/lib/command';
import {
    type DefaultChannelAssignments,
    type SellerChannelKind,
    UPGRADE_DECISIONS_FILE,
    V4UpgradeDecisions,
} from '@vendure/common/lib/upgrade-steps';

import type { Finding } from '../preflight.js';

import { formatSampleIds } from './upgrade-preview.render.js';
import type { UpgradePreviewOutput } from './upgrade-preview.schema.js';

type Previews = UpgradePreviewOutput['previews'];

/**
 * The codes of the findings of the preview, beside those of the preflight. They are stable: a
 * script or an agent may match on them. Add codes, never change or reuse one.
 */
export const PREVIEW_CODES = {
    /** Administrators hold grants on the default Channel, and `defaultChannelAssignments` is not decided. */
    defaultChannelAssignments: 'decision-default-channel-assignments',
    /** Seller detection makes a Channel a Seller, and `sellerChannels` does not confirm its kind. */
    sellerChannels: 'decision-seller-channels',
    /** There is more than one Store, and `customerPools` is not decided. */
    customerPools: 'decision-customer-pools',
    /** Order lines were rescaled in 3.8, and `v38RescaleRan` is not decided. */
    v38RescaleRan: 'decision-v38-rescale-ran',
    /** Customers lose access to Channels. */
    customersLosingAccess: 'customers-losing-access',
    /** The Customer role carried permissions besides `Authenticated`, which Customers lose. */
    customerRolePermissionsDropped: 'customer-role-permissions-dropped',
    /** Roles that a Store will own hold permissions that apply only globally. */
    storeRolesWithGlobalOnlyPermissions: 'store-roles-global-only-permissions',
    /** Products or Collections share a slug. */
    slugConflicts: 'slug-conflicts',
    /** Rows of StoreRecord plugin entities are in no Channel, so the migration gives them no Store. */
    pluginRowsInNoChannel: 'plugin-rows-in-no-channel',
    /** The timestamps were written in two timezones, so the timestamptz conversion needs a timezone. */
    timestamptzOffset: 'timestamptz-offset',
    /** The orders contradict the timezone of this process, so the timestamptz conversion refuses them. */
    timestamptzProcessTimezone: 'timestamptz-process-timezone',
    /** A table is partitioned by a date column, which the timestamptz conversion cannot convert. */
    timestamptzPartitionKey: 'timestamptz-partition-key',
    /** The staging columns of the v4 upgrade plugin are only partly there. */
    upgradePluginLayoutIncomplete: 'upgrade-plugin-layout-incomplete',
    /** Channels have their own stock settings, which the global ones overwrite. */
    stockSettingsOverwritten: 'stock-settings-overwritten',
} as const;

const DOCS = 'https://docs.vendure.io/guides/developer-guide/migrating-from-v3';
const DOCS_DATABASE_MIGRATION = `${DOCS}/database-migration`;

/** The decisions that the preview ran with: the decisions file, and the flags that override it. */
export interface PreviewDecisions {
    decisions: V4UpgradeDecisions;
    defaultChannelAssignments?: DefaultChannelAssignments;
    sellerChannels?: Record<string, SellerChannelKind>;
}

function decide(key: string, description: string, message: string, code: string, docs: string): Finding {
    return {
        code,
        severity: 'decision',
        message,
        fix: { description: `Set "${key}" in ${UPGRADE_DECISIONS_FILE}: ${description}` },
        docs,
    };
}

/** `1 Store` or `2 Stores`. */
function plural(n: number, one: string, many = `${one}s`): string {
    return `${n} ${n === 1 ? one : many}`;
}

/**
 * The findings of the previews that ran: the decisions they need that are not answered, and what
 * to check.
 */
export function previewFindings(previews: Previews, answered: PreviewDecisions): Finding[] {
    const checks = [
        defaultChannelAssignmentsFinding(previews, answered),
        sellerChannelsFinding(previews, answered),
        customerPoolsFinding(previews, answered),
        customersLosingAccessFinding(previews),
        customerRolePermissionsFinding(previews),
        globalOnlyPermissionsFinding(previews),
        slugConflictsFinding(previews),
        pluginRowsInNoChannelFinding(previews),
        timestamptzOffsetFinding(previews),
        timestamptzProcessTimezoneFinding(previews),
        timestamptzPartitionKeyFinding(previews),
        upgradePluginLayoutFinding(previews),
        v38RescaleRanFinding(previews, answered),
        stockSettingsFinding(previews),
    ];
    return checks.filter((finding): finding is Finding => finding !== undefined);
}

function defaultChannelAssignmentsFinding(previews: Previews, answered: PreviewDecisions) {
    const grants =
        previews.roleAssignments?.defaultChannelGrants.assignmentCount ??
        previews.channels?.report.review.defaultChannelAdmins?.assignmentCount ??
        0;
    if (grants === 0 || answered.defaultChannelAssignments) {
        return undefined;
    }
    return decide(
        'defaultChannelAssignments',
        '"global" (every Store) or "store" (the default Store only)',
        `${plural(grants, 'role grant')} on the default Channel must go somewhere. With "global" (the ` +
            'default) their holders get the same grants in every Store, also in Stores created later. With ' +
            '"store" they keep them in the default Store only.',
        PREVIEW_CODES.defaultChannelAssignments,
        `${DOCS}/role-assignments`,
    );
}

function sellerChannelsFinding(previews: Previews, answered: PreviewDecisions) {
    const confirmed = answered.sellerChannels ?? {};
    const unconfirmed = (previews.channels?.sellerChannels ?? []).filter(
        c => c.detectedKind !== 'store' && !confirmed[c.code],
    );
    if (!unconfirmed.length) {
        return undefined;
    }
    const kinds = unconfirmed.map(c =>
        c.detectedKind === 'seller' ? `${c.code} a Seller` : `${c.code} a Seller with a Store`,
    );
    return decide(
        'sellerChannels',
        'the kind of each Channel by its code: "seller", "seller-and-store" or "store"',
        `Seller detection makes ${kinds.join(', ')}. Confirm the kind of each, or set another.`,
        PREVIEW_CODES.sellerChannels,
        `${DOCS}/channels#preview-the-migration`,
    );
}

function customerPoolsFinding(previews: Previews, answered: PreviewDecisions) {
    const stores = previews.channels?.after.stores ?? 0;
    if (stores < 2 || answered.decisions.customerPools) {
        return undefined;
    }
    return decide(
        'customerPools',
        '"shared", "per-channel" or "per-seller"',
        `The migration makes ${stores} Stores. Decide whether their Customers share one CustomerPool, or ` +
            'get one pool per Channel or per Seller.',
        PREVIEW_CODES.customerPools,
        DOCS_DATABASE_MIGRATION,
    );
}

function customersLosingAccessFinding(previews: Previews): Finding | undefined {
    const losing = previews.roleAssignments?.customersLosingAccess ?? 0;
    if (losing === 0) {
        return undefined;
    }
    return {
        code: PREVIEW_CODES.customersLosingAccess,
        severity: 'warning',
        message:
            `${plural(losing, 'Customer')} lose access to a Channel they are not a member of. With the default ` +
            'CustomerStoreLinkStrategy, a signed-in Customer is linked to the Store again on their next ' +
            'request there.',
        docs: `${DOCS}/role-assignments`,
    };
}

function customerRolePermissionsFinding(previews: Previews): Finding | undefined {
    const dropped = previews.roleAssignments?.customerRoleDroppedPermissions ?? [];
    if (!dropped.length) {
        return undefined;
    }
    return {
        code: PREVIEW_CODES.customerRolePermissionsDropped,
        severity: 'warning',
        message:
            'v4 removes the Customer role, so Customers lose its permissions besides Authenticated: ' +
            `${dropped.join(', ')}.`,
        docs: `${DOCS}/role-assignments`,
    };
}

function globalOnlyPermissionsFinding(previews: Previews): Finding | undefined {
    const roles =
        previews.roleAssignments?.storeRolesWithGlobalOnlyPermissions ??
        previews.channels?.report.review.storeRolesWithGlobalOnlyPermissions ??
        [];
    if (!roles.length) {
        return undefined;
    }
    const described = roles.map(r => `${r.roleCode} (${r.permissions.join(', ')})`);
    return {
        code: PREVIEW_CODES.storeRolesWithGlobalOnlyPermissions,
        severity: 'warning',
        message:
            'These Roles become owned by a Store, where their global-only permissions grant nothing, and ' +
            `cannot be updated until those are removed: ${described.join('; ')}.`,
        docs: `${DOCS}/role-assignments`,
    };
}

function slugConflictsFinding(previews: Previews): Finding | undefined {
    const conflicts = previews.slugConflicts ?? previews.channels?.report.review.slugConflicts ?? [];
    if (!conflicts.length) {
        return undefined;
    }
    return {
        code: PREVIEW_CODES.slugConflicts,
        severity: 'warning',
        message:
            `${plural(conflicts.length, 'slug')} shared by several Products or Collections of one Store. v4 ` +
            'keeps them, but a lookup by slug finds only one.',
        docs: DOCS_DATABASE_MIGRATION,
    };
}

function pluginRowsInNoChannelFinding(previews: Previews): Finding | undefined {
    const entities = (previews.channels?.report.review.entityRowsInNoChannel ?? []).filter(
        e => e.shape === 'StoreRecord' && e.rows !== null,
    );
    if (!entities.length) {
        return undefined;
    }
    const counts = entities.map(({ entity, rows, sampleIds }) => {
        const n = rows ?? 0;
        return `${entity}: ${plural(n, 'row')} (ids ${formatSampleIds(sampleIds, n)})`;
    });
    return {
        code: PREVIEW_CODES.pluginRowsInNoChannel,
        severity: 'warning',
        message:
            `These StoreRecord plugin entities have rows in no Channel: ${counts.join('; ')}. The migration ` +
            'cannot tell their Store, so it leaves "storeId" empty, and the column stays nullable.',
        fix: {
            description:
                'On v3, assign each row to a Channel in the join table of the entity, or delete the rows you do ' +
                'not need. After the migration, set the "storeId" of each row instead',
        },
        docs: `${DOCS}/channels#rows-in-no-channel`,
    };
}

function timestamptzOffsetFinding(previews: Previews): Finding | undefined {
    const offsets = previews.timestamptz?.offsetByMonth.filter(m => m.conclusive && m.hours !== 0) ?? [];
    if (!offsets.length) {
        return undefined;
    }
    const months = offsets.map(m => `${m.month}: ${m.hours}h`);
    return {
        code: PREVIEW_CODES.timestamptzOffset,
        severity: 'warning',
        message:
            'The Node.js process and the database session wrote timestamps in different timezones ' +
            `(${months.join(', ')}). The timestamptz conversion needs the timezone of the process.`,
        docs: `${DOCS}/date-time-columns`,
    };
}

function timestamptzProcessTimezoneFinding(previews: Previews): Finding | undefined {
    const t = previews.timestamptz;
    if (!t || (!t.mismatches.length && !t.timezoneError)) {
        return undefined;
    }
    const months = t.mismatches.map(m => `${m.month}: ${m.hours}h, expected ${m.expectedHours}h`);
    // No offset in any month means that the process wrote in the timezone of the session
    const sameZone = t.mismatches.length > 0 && t.mismatches.every(m => m.hours === 0);
    const option = sameZone ? `processTimezone: '${t.sessionTimezone}'` : 'processTimezone';
    return {
        code: PREVIEW_CODES.timestamptzProcessTimezone,
        severity: 'warning',
        message:
            t.timezoneError ??
            'The timestamptz migration takes the timezone of the process that runs it, which is ' +
                `${t.processTimezone} here, but the orders were not written in it. The offset from the ` +
                `database session (${t.sessionTimezone}) that the orders show: ${months.join('; ')}. The ` +
                'migration refuses to convert the dates with this timezone.',
        fix: {
            description:
                'Write the migrations with "vendure migrate upgrade generate", and pass the timezone the v3 ' +
                `server ran in to migrateTimestampColumnsToTimestamptz() as ${option}`,
        },
        docs: `${DOCS}/date-time-columns#checking-which-timezones-your-data-was-written-in`,
    };
}

function timestamptzPartitionKeyFinding(previews: Previews): Finding | undefined {
    const columns = previews.timestamptz?.partitionKeyColumns ?? [];
    if (!columns.length) {
        return undefined;
    }
    return {
        code: PREVIEW_CODES.timestamptzPartitionKey,
        severity: 'warning',
        message:
            'Postgres cannot change the type of a column in a partition key, so the timestamptz migration ' +
            `refuses these tables: ${columns.map(c => `${c.table} (${c.column})`).join(', ')}.`,
        fix: {
            description:
                'Write the migrations with "vendure migrate upgrade generate", and convert each table in the ' +
                'timestamptz migration before the helper runs, or pass it in skipTables',
        },
        docs: `${DOCS}/date-time-columns#partitioned-tables`,
    };
}

function upgradePluginLayoutFinding(previews: Previews): Finding | undefined {
    const missing = previews.orderPricing?.upgradePlugin.missing ?? [];
    if (!missing.length) {
        return undefined;
    }
    return {
        code: PREVIEW_CODES.upgradePluginLayoutIncomplete,
        severity: 'blocker',
        message:
            'The staging columns of @vendure/v4-upgrade-plugin are only partly there, so the generated ' +
            `migration refuses the database. Missing: ${missing.join(', ')}.`,
        fix: { description: 'Run the migrations of the v4 upgrade plugin, or remove its columns' },
        docs: `${DOCS}/order-pricing`,
    };
}

function v38RescaleRanFinding(previews: Previews, answered: PreviewDecisions) {
    const rescaled = previews.orderPricing?.v38.rescaledLines ?? 0;
    if (rescaled === 0 || answered.decisions.v38RescaleRan !== undefined) {
        return undefined;
    }
    return decide(
        'v38RescaleRan',
        'true when the 3.8 migration rescaleOrderLinePromotionAdjustments() ran, false otherwise',
        `Order lines partly cancelled before 3.8 with an item promotion: ${rescaled}. The order pricing ` +
            'backfill needs to know whether the 3.8 migration rescaled them.',
        PREVIEW_CODES.v38RescaleRan,
        `${DOCS}/order-pricing`,
    );
}

function stockSettingsFinding(previews: Previews): Finding | undefined {
    const stock = previews.stockSettings;
    const overwritten = stock
        ? [
              ...stock.trackInventory.channelsToOverwrite.map(c => `${c.code} (trackInventory)`),
              ...stock.outOfStockThreshold.channelsToOverwrite.map(c => `${c.code} (outOfStockThreshold)`),
          ]
        : [];
    if (!overwritten.length) {
        return undefined;
    }
    return {
        code: PREVIEW_CODES.stockSettingsOverwritten,
        severity: 'warning',
        message:
            'v3 read the stock settings of the Global Settings only. The migration copies them to every ' +
            `Channel, and overwrites these Channel values: ${overwritten.join(', ')}.`,
        docs: DOCS_DATABASE_MIGRATION,
    };
}

/** The person need of a `decision` finding, which a person answers in the decisions file. */
export function decisionNeed(finding: Finding): PersonNeed {
    return {
        kind: 'person',
        action: 'decide',
        code: finding.code,
        summary: `${finding.message} ${finding.fix?.description ?? ''}`.trim(),
        url: finding.docs ?? DOCS_DATABASE_MIGRATION,
    };
}

/**
 * The counts of the previews that ran, by a flat name, such as `channels.after.stores`, for
 * `--compare`.
 */
export function previewCounts(previews: Previews): Record<string, number> {
    const counts: Record<string, number> = {};
    const put = (name: string, value: number | null | undefined) => {
        if (typeof value === 'number') {
            counts[name] = value;
        }
    };
    const { channels, roleAssignments, timestamptz, orderPricing, stockSettings } = previews;
    if (channels) {
        for (const [key, value] of Object.entries(channels.before)) {
            put(`channels.before.${key}`, value);
        }
        put('channels.after.stores', channels.after.stores);
        put('channels.after.markets', channels.after.markets);
        put('channels.after.salesChannels', channels.after.salesChannels);
        put('channels.after.sellerListings', channels.after.sellerListings);
        for (const [code, orders] of Object.entries(channels.after.ordersByStore)) {
            put(`channels.after.ordersByStore.${code}`, orders);
        }
        put('channels.pools', channels.pools.length);
        put('channels.roleAssignments', channels.roleAssignments);
    }
    if (roleAssignments) {
        put('roleAssignments.users', roleAssignments.migration.userCount);
        put('roleAssignments.assignments', roleAssignments.migration.assignmentCount);
        put('roleAssignments.customersLosingAccess', roleAssignments.customersLosingAccess);
        put('roleAssignments.defaultChannelGrants', roleAssignments.defaultChannelGrants.assignmentCount);
    }
    if (previews.slugConflicts) {
        put('slugConflicts', previews.slugConflicts.length);
    }
    if (timestamptz) {
        put('timestamptz.columns', timestamptz.columns.length);
    }
    if (orderPricing) {
        put('orderPricing.orders', orderPricing.orders);
        put('orderPricing.detachedShippingLines', orderPricing.detachedShippingLines);
        put('orderPricing.detachedOrderLines', orderPricing.detachedOrderLines);
        put('orderPricing.detachedSurcharges', orderPricing.detachedSurcharges);
        put('orderPricing.v38RescaledLines', orderPricing.v38.rescaledLines);
    }
    if (stockSettings) {
        put(
            'stockSettings.channelsToOverwrite',
            stockSettings.trackInventory.channelsToOverwrite.length +
                stockSettings.outOfStockThreshold.channelsToOverwrite.length,
        );
    }
    return counts;
}

/** The section of a count: the first part of its name, such as `channels` of `channels.after.stores`. */
function sectionOf(count: string): string {
    return count.split('.')[0];
}

/**
 * Compares the counts of a saved preview with those of this one, section by section. A section
 * that both previews ran is compared in full: a count that only one of them has is a difference,
 * as when a v3 table is gone. The counts of a section that only one of them ran are not compared.
 * Every section has counts, so the sections a preview ran are those its counts name. The previews
 * match only when they share a section and no count differs.
 */
export function compareCounts(
    saved: Record<string, number>,
    current: Record<string, number>,
): Omit<NonNullable<UpgradePreviewOutput['comparison']>, 'file'> {
    const savedSections = new Set(Object.keys(saved).map(sectionOf));
    const currentSections = new Set(Object.keys(current).map(sectionOf));
    const differences: Array<{ count: string; saved: number | null; current: number | null }> = [];
    const notCompared: string[] = [];
    let compared = 0;
    for (const name of new Set([...Object.keys(saved), ...Object.keys(current)])) {
        const section = sectionOf(name);
        if (!savedSections.has(section) || !currentSections.has(section)) {
            notCompared.push(name);
            continue;
        }
        compared++;
        if (saved[name] !== current[name]) {
            differences.push({ count: name, saved: saved[name] ?? null, current: current[name] ?? null });
        }
    }
    return {
        matches: compared > 0 && differences.length === 0,
        compared,
        differences,
        notCompared: [...notCompared].sort((x, y) => x.localeCompare(y)),
    };
}
