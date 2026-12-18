import type { PersonNeed } from '@vendure/common/lib/command';

import { DECISIONS_FILE_NAME, UpgradeDecisions } from '../decisions-file.js';
import type { Finding } from '../preflight.js';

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
    /** This version of the CLI cannot apply the `customerPools` of the decisions file to the preview. */
    customerPoolsNotPreviewed: 'customer-pools-not-previewed',
    /** Customers lose access to Channels. */
    customersLosingAccess: 'customers-losing-access',
    /** The Customer role carried permissions besides `Authenticated`, which Customers lose. */
    customerRolePermissionsDropped: 'customer-role-permissions-dropped',
    /** Roles that a Store will own hold permissions that apply only globally. */
    storeRolesWithGlobalOnlyPermissions: 'store-roles-global-only-permissions',
    /** Products or Collections share a slug. */
    slugConflicts: 'slug-conflicts',
    /** The timestamps were written in two timezones, so the timestamptz conversion needs a timezone. */
    timestamptzOffset: 'timestamptz-offset',
    /** The staging columns of the v4 upgrade plugin are only partly there. */
    upgradePluginLayoutIncomplete: 'upgrade-plugin-layout-incomplete',
    /** Channels have their own stock settings, which the global ones overwrite. */
    stockSettingsOverwritten: 'stock-settings-overwritten',
} as const;

const DOCS = 'https://docs.vendure.io/guides/developer-guide/migrating-from-v3';
const DOCS_DATABASE_MIGRATION = `${DOCS}/database-migration`;

/** The decisions that the preview ran with: the decisions file, and the flags that override it. */
export interface PreviewDecisions {
    decisions: UpgradeDecisions;
    defaultChannelAssignments?: 'global' | 'store';
    sellerChannels?: Record<string, 'store' | 'seller' | 'seller-and-store'>;
}

function decide(key: string, description: string, message: string, code: string, docs: string): Finding {
    return {
        code,
        severity: 'decision',
        message,
        fix: { description: `Set "${key}" in ${DECISIONS_FILE_NAME}: ${description}` },
        docs,
    };
}

/**
 * The findings of the previews that ran: the decisions they need that are not answered, and what
 * to check. `canPreviewCustomerPools` is whether the preview applied the `customerPools` decision.
 */
export function previewFindings(
    previews: Previews,
    answered: PreviewDecisions,
    canPreviewCustomerPools: boolean,
): Finding[] {
    const findings: Finding[] = [];
    const { decisions } = answered;
    const { channels, roleAssignments } = previews;

    const defaultChannelGrants =
        roleAssignments?.defaultChannelGrants.assignmentCount ??
        channels?.report.review.defaultChannelAdmins?.assignmentCount ??
        0;
    if (defaultChannelGrants > 0 && !answered.defaultChannelAssignments) {
        findings.push(
            decide(
                'defaultChannelAssignments',
                '"global" (every Store) or "store" (the default Store only)',
                `${defaultChannelGrants} role grant${defaultChannelGrants === 1 ? '' : 's'} on the default Channel ` +
                    'must go somewhere. With "global" (the default) their holders get the same grants in every ' +
                    'Store, also in Stores created later. With "store" they keep them in the default Store only.',
                PREVIEW_CODES.defaultChannelAssignments,
                `${DOCS}/role-assignments`,
            ),
        );
    }

    if (channels) {
        const confirmed = answered.sellerChannels ?? {};
        const unconfirmed = channels.sellerChannels.filter(
            c => c.detectedKind !== 'store' && !confirmed[c.code],
        );
        if (unconfirmed.length) {
            findings.push(
                decide(
                    'sellerChannels',
                    'the kind of each Channel by its code: "seller", "seller-and-store" or "store"',
                    `Seller detection makes ${unconfirmed
                        .map(
                            c =>
                                `${c.code} a ${c.detectedKind === 'seller' ? 'Seller' : 'Seller with a Store'}`,
                        )
                        .join(', ')}. Confirm the kind of each, or set another.`,
                    PREVIEW_CODES.sellerChannels,
                    `${DOCS}/channels#preview-the-migration`,
                ),
            );
        }
        if (channels.after.stores > 1 && !decisions.customerPools) {
            findings.push(
                decide(
                    'customerPools',
                    '"shared", "per-channel" or "per-seller"',
                    `The migration makes ${channels.after.stores} Stores. Decide whether their Customers share one ` +
                        'CustomerPool, or get one pool per Channel or per Seller.',
                    PREVIEW_CODES.customerPools,
                    DOCS_DATABASE_MIGRATION,
                ),
            );
        }
        if (decisions.customerPools && decisions.customerPools !== 'shared' && !canPreviewCustomerPools) {
            findings.push({
                code: PREVIEW_CODES.customerPoolsNotPreviewed,
                severity: 'warning',
                message:
                    `The decisions file sets customerPools to "${decisions.customerPools}", but this version of ` +
                    'the CLI previews the shared pool only. The CustomerPools, and the role assignments of their ' +
                    'Customers, differ from the preview.',
            });
        }
    }

    if (roleAssignments) {
        if (roleAssignments.customersLosingAccess > 0) {
            findings.push({
                code: PREVIEW_CODES.customersLosingAccess,
                severity: 'warning',
                message:
                    `${roleAssignments.customersLosingAccess} Customer${roleAssignments.customersLosingAccess === 1 ? '' : 's'} ` +
                    'lose access to a Channel they are not a member of. With the default CustomerStoreLinkStrategy, ' +
                    'a signed-in Customer is linked to the Store again on their next request there.',
                docs: `${DOCS}/role-assignments`,
            });
        }
        if (roleAssignments.customerRoleDroppedPermissions.length) {
            findings.push({
                code: PREVIEW_CODES.customerRolePermissionsDropped,
                severity: 'warning',
                message:
                    'v4 removes the Customer role, so Customers lose its permissions besides Authenticated: ' +
                    `${roleAssignments.customerRoleDroppedPermissions.join(', ')}.`,
                docs: `${DOCS}/role-assignments`,
            });
        }
    }
    const globalOnly =
        roleAssignments?.storeRolesWithGlobalOnlyPermissions ??
        channels?.report.review.storeRolesWithGlobalOnlyPermissions ??
        [];
    if (globalOnly.length) {
        findings.push({
            code: PREVIEW_CODES.storeRolesWithGlobalOnlyPermissions,
            severity: 'warning',
            message:
                'These Roles become owned by a Store, where their global-only permissions grant nothing, and ' +
                `cannot be updated until those are removed: ${globalOnly.map(r => `${r.roleCode} (${r.permissions.join(', ')})`).join('; ')}.`,
            docs: `${DOCS}/role-assignments`,
        });
    }

    const slugConflicts = previews.slugConflicts ?? channels?.report.review.slugConflicts ?? [];
    if (slugConflicts.length) {
        findings.push({
            code: PREVIEW_CODES.slugConflicts,
            severity: 'warning',
            message:
                `${slugConflicts.length} slug${slugConflicts.length === 1 ? ' is' : 's are'} shared by several ` +
                'Products or Collections of one Store. v4 keeps them, but a lookup by slug finds only one.',
            docs: DOCS_DATABASE_MIGRATION,
        });
    }

    const offsets = previews.timestamptz?.offsetByMonth.filter(m => m.conclusive && m.hours !== 0) ?? [];
    if (offsets.length) {
        findings.push({
            code: PREVIEW_CODES.timestamptzOffset,
            severity: 'warning',
            message:
                'The Node.js process and the database session wrote timestamps in different timezones ' +
                `(${offsets.map(m => `${m.month}: ${m.hours}h`).join(', ')}). The timestamptz conversion needs ` +
                'the timezone of the process.',
            docs: `${DOCS}/date-time-columns`,
        });
    }

    const pricing = previews.orderPricing;
    if (pricing?.upgradePlugin.missing.length) {
        findings.push({
            code: PREVIEW_CODES.upgradePluginLayoutIncomplete,
            severity: 'blocker',
            message:
                'The staging columns of @vendure/v4-upgrade-plugin are only partly there, so the generated ' +
                `migration refuses the database. Missing: ${pricing.upgradePlugin.missing.join(', ')}.`,
            fix: { description: 'Run the migrations of the v4 upgrade plugin, or remove its columns' },
            docs: `${DOCS}/order-pricing`,
        });
    }
    if (pricing && pricing.v38.rescaledLines > 0 && decisions.v38RescaleRan === undefined) {
        findings.push(
            decide(
                'v38RescaleRan',
                'true when the 3.8 migration rescaleOrderLinePromotionAdjustments() ran, false otherwise',
                `${pricing.v38.rescaledLines} order line${pricing.v38.rescaledLines === 1 ? ' was' : 's were'} ` +
                    'partly cancelled before 3.8 with an item promotion. The order pricing backfill needs to ' +
                    'know whether the 3.8 migration rescaled them.',
                PREVIEW_CODES.v38RescaleRan,
                `${DOCS}/order-pricing`,
            ),
        );
    }

    const stock = previews.stockSettings;
    if (stock) {
        const overwritten = [
            ...stock.trackInventory.channelsToOverwrite.map(c => `${c.code} (trackInventory)`),
            ...stock.outOfStockThreshold.channelsToOverwrite.map(c => `${c.code} (outOfStockThreshold)`),
        ];
        if (overwritten.length) {
            findings.push({
                code: PREVIEW_CODES.stockSettingsOverwritten,
                severity: 'warning',
                message:
                    'v3 read the stock settings of the Global Settings only. The migration copies them to every ' +
                    `Channel, and overwrites these Channel values: ${overwritten.join(', ')}.`,
                docs: DOCS_DATABASE_MIGRATION,
            });
        }
    }
    return findings;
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

/**
 * Compares the counts of a saved preview with those of this one. Only the counts that both have
 * are compared: the others belong to a section that only one of them ran.
 */
export function compareCounts(
    saved: Record<string, number>,
    current: Record<string, number>,
): Omit<NonNullable<UpgradePreviewOutput['comparison']>, 'file'> {
    const differences: Array<{ count: string; saved: number; current: number }> = [];
    const notCompared: string[] = [];
    for (const name of new Set([...Object.keys(saved), ...Object.keys(current)])) {
        if (!(name in saved) || !(name in current)) {
            notCompared.push(name);
        } else if (saved[name] !== current[name]) {
            differences.push({ count: name, saved: saved[name], current: current[name] });
        }
    }
    return { matches: differences.length === 0, differences, notCompared: notCompared.sort() };
}
