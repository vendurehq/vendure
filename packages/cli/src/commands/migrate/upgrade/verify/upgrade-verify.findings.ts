import type { V4UpgradeVerification } from '@vendure/core/upgrade';

import { SELLER_CHANNEL_TABLE, UpgradeState } from '../phase.js';
import { Finding, isChannelsJoinTable } from '../preflight.js';
import { compareCounts } from '../preview/upgrade-preview.findings.js';
import { isUpgradeMigrationClass } from '../upgrade-files.js';

import type { UpgradeVerifyOutput } from './upgrade-verify.schema.js';

/**
 * The codes of the findings of `vendure migrate upgrade verify`. They are stable: a script or an
 * agent may match on them. Add codes, never change or reuse one.
 */
export const VERIFY_CODES = {
    /** Parts of the upgrade have not run, other than the removal of the v3 tables. */
    upgradeIncomplete: 'upgrade-incomplete',
    /** The project has migrations that the database has not applied. */
    migrationsPending: 'migrations-pending',
    /** The schema differs from the entities: a migration generated now would not be empty. */
    schemaOutOfSync: 'schema-out-of-sync',
    /** Postgres date columns are still `timestamp`. */
    timestamptzPending: 'timestamptz-pending',
    /** A data migration has not run, so Vendure v4 refuses to start. */
    dataMigrationRefusal: 'data-migration-refusal',
    /** A data migration check that Vendure v4 logs as a warning on startup. */
    dataMigrationWarning: 'data-migration-warning',
    /** The counts differ from those of the saved preview of `--compare`, and are higher or not comparable. */
    countsDiffer: 'counts-differ',
    /** A count is lower than the saved preview of `--compare` predicted, so rows are missing. */
    countsLost: 'counts-lost',
    /** ProductVariants of the same owner share a SKU, which v4 requires to be unique. */
    skuConflicts: 'sku-conflicts',
    /** The v3 tables are kept for a rolling deployment, until `vendure migrate upgrade finish`. */
    finishPending: 'finish-pending',
    /** The search index was built by v3, and v4 needs it built again. */
    rebuildSearchIndex: 'rebuild-search-index',
} as const;

const DOCS_DATABASE_MIGRATION =
    'https://docs.vendure.io/guides/developer-guide/migrating-from-v3/database-migration';

/** The number of statements or SKUs a finding names before it says how many more there are. */
const LISTED = 10;

/** The v3 tables of the Channels that the removal at the end of the upgrade drops. */
export function legacyChannelTables(tables: string[]): string[] {
    return tables.filter(
        t =>
            t === 'channel' ||
            t === 'product_variant_price' ||
            t === SELLER_CHANNEL_TABLE ||
            isChannelsJoinTable(t),
    );
}

export interface VerifyFindingsInput {
    state: UpgradeState;
    /** The project's migrations that the database has not applied, or `null` when unknown. */
    pendingMigrations: string[] | null;
    /** The checks of the project's v4 core, or `null` when they did not run. */
    verification: V4UpgradeVerification | null;
    legacyTables: string[];
    comparison?: UpgradeVerifyOutput['comparison'];
}

/** The findings of a verification, in the order the upgrade runs. */
export function verifyFindings(input: VerifyFindingsInput): Finding[] {
    const { state, pendingMigrations, verification } = input;
    const findings: Finding[] = [];
    const pendingSteps = state.steps
        .filter(s => s.state === 'pending' && s.step !== 'legacy-tables')
        .map(s => s.step);
    if (pendingSteps.length) {
        findings.push({
            code: VERIFY_CODES.upgradeIncomplete,
            severity: 'blocker',
            message: `Parts of the upgrade have not run: ${pendingSteps.join(', ')}.`,
            fix: {
                description: 'Run the upgrade migrations that have not run yet',
                path: ['migrate', 'upgrade', 'run'],
                input: {},
            },
            docs: DOCS_DATABASE_MIGRATION,
        });
    }
    if (pendingMigrations?.length) {
        findings.push({
            code: VERIFY_CODES.migrationsPending,
            severity: 'blocker',
            message:
                `${pendingMigrations.length} migration${pendingMigrations.length === 1 ? ' has' : 's have'} ` +
                `not run: ${pendingMigrations.join(', ')}. The checks of the data run once they have.`,
            // The upgrade migrations run with their own command, which reports and resumes them
            fix: pendingMigrations.some(isUpgradeMigrationClass)
                ? {
                      description: 'Run the pending migrations',
                      path: ['migrate', 'upgrade', 'run'],
                      input: {},
                  }
                : { description: 'Run the pending migrations', path: ['migrate', 'run'], input: {} },
        });
    }
    if (verification) {
        findings.push(...schemaFindings(verification), ...dataMigrationFindings(verification));
        if (verification.skuConflicts?.length) {
            const conflicts = verification.skuConflicts;
            findings.push({
                code: VERIFY_CODES.skuConflicts,
                severity: 'warning',
                message:
                    `${conflicts.length} SKU${conflicts.length === 1 ? ' is' : 's are'} used by more than one ` +
                    'ProductVariant of the same owner, which v4 requires to be unique: ' +
                    listed(conflicts.map(c => `"${c.sku}" (variants ${c.variantIds.join(', ')})`)) +
                    '. The variants keep their SKU, but no other variant of the owner can take it.',
                fix: { description: 'Give each of the variants its own SKU' },
            });
        }
    }
    if (input.comparison && !input.comparison.matches) {
        findings.push(...comparisonFindings(input.comparison));
    }
    if (state.phase === 'finish-pending') {
        findings.push({
            code: VERIFY_CODES.finishPending,
            severity: 'info',
            message:
                `The v3 tables are kept for a rolling deployment: ${listed(input.legacyTables)}. Once every ` +
                'v3 server and worker has stopped, remove them.',
            fix: {
                description: 'Remove the v3 tables',
                path: ['migrate', 'upgrade', 'finish'],
                input: {},
            },
            docs: DOCS_DATABASE_MIGRATION,
        });
    }
    if (state.phase === 'finish-pending' || state.phase === 'migrated') {
        findings.push({
            code: VERIFY_CODES.rebuildSearchIndex,
            severity: 'info',
            message: 'v4 searches an index of its own shape. Rebuild the search index once v4 runs.',
            fix: {
                description: 'Run the reindex job, for example with the reindex mutation of the Admin API',
            },
        });
    }
    return findings;
}

type Comparison = NonNullable<UpgradeVerifyOutput['comparison']>;

/** Describes the differences as `name saved in the preview, current now`. */
function describeDifferences(differences: Comparison['differences']): string {
    return differences
        .map(d => `${d.count} ${d.saved ?? 'none'} in the preview, ${d.current ?? 'none'} now`)
        .join('; ');
}

/**
 * The findings of the counts that differ from the saved preview. A count that is lower than the
 * preview predicted is a blocker, because the upgrade may not have kept every Store, Market,
 * SalesChannel, Seller Listing or Order. Only `verify --compare` and `rehearse` find it: `finish`
 * has no comparison. A v3 server that kept running after the preview can also have lowered a
 * count, for example by deleting a draft Order or a Channel, and a higher count may come from
 * Channels and Orders it created, which is why a higher count is only a warning.
 */
function comparisonFindings(comparison: Comparison): Finding[] {
    if (!comparison.compared) {
        return [
            {
                code: VERIFY_CODES.countsDiffer,
                severity: 'warning',
                message:
                    'The saved preview has none of the counts of the Channels migration to compare with.',
            },
        ];
    }
    const lost = comparison.differences.filter(d => d.saved !== null && (d.current ?? 0) < d.saved);
    const added = comparison.differences.filter(d => !lost.includes(d));
    const findings: Finding[] = [];
    if (lost.length) {
        findings.push({
            code: VERIFY_CODES.countsLost,
            severity: 'blocker',
            message:
                `${lost.length === 1 ? 'A count is' : 'Counts are'} lower than the saved preview predicted: ` +
                `${describeDifferences(lost)}. The upgrade may not have kept every row.`,
            fix: {
                description:
                    'Find the missing rows, or restore the database from the backup and run the upgrade again. ' +
                    'If v3 servers that kept running after the preview deleted them, for example draft Orders ' +
                    'or Channels, run verify without --compare',
            },
            docs: DOCS_DATABASE_MIGRATION,
        });
    }
    if (added.length) {
        findings.push({
            code: VERIFY_CODES.countsDiffer,
            severity: 'warning',
            message:
                `The counts differ from the saved preview: ${describeDifferences(added)}. ` +
                'Channels and Orders that v3 servers created since the preview add to them.',
        });
    }
    return findings;
}

function schemaFindings(verification: V4UpgradeVerification): Finding[] {
    const findings: Finding[] = [];
    if (verification.timestampColumns) {
        findings.push({
            code: VERIFY_CODES.timestamptzPending,
            severity: 'blocker',
            message:
                verification.timestampColumns === 1
                    ? '1 date column is still of the type timestamp. v4 needs timestamptz.'
                    : `${verification.timestampColumns} date columns are still of the type timestamp. v4 needs timestamptz.`,
            fix: {
                description: 'Generate the upgrade migrations, which convert them first, and run them',
            },
            docs: DOCS_DATABASE_MIGRATION,
        });
    }
    const { schemaChanges } = verification;
    if (schemaChanges.length) {
        findings.push({
            code: VERIFY_CODES.schemaOutOfSync,
            severity: 'blocker',
            message:
                `The schema differs from the entities: a migration generated now would hold ` +
                `${schemaChanges.length} statement${schemaChanges.length === 1 ? '' : 's'}: ${listed(schemaChanges)}`,
            fix: {
                description: 'Generate a migration of the differences, review it and run it',
                path: ['migrate', 'generate'],
                input: {},
            },
        });
    }
    return findings;
}

function dataMigrationFindings(verification: V4UpgradeVerification): Finding[] {
    return verification.dataMigrations.map(finding =>
        finding.severity === 'refusal'
            ? {
                  code: VERIFY_CODES.dataMigrationRefusal,
                  severity: 'blocker' as const,
                  message: `${finding.check}: ${finding.message}`,
                  docs: DOCS_DATABASE_MIGRATION,
              }
            : {
                  code: VERIFY_CODES.dataMigrationWarning,
                  severity: 'warning' as const,
                  message: `${finding.check}: ${finding.message}`,
              },
    );
}

function listed(items: string[]): string {
    return items.length > LISTED
        ? `${items.slice(0, LISTED).join(', ')} and ${items.length - LISTED} more`
        : items.join(', ');
}

/** The prefix of the counts of a preview that the Channels migration writes. */
const AFTER = 'channels.after.';

/**
 * The counts of the migrated database, named as the preview names its prediction of them
 * (`previewCounts()`), so that they compare with a preview saved with `--output`.
 */
export function verifyCounts(counts: NonNullable<V4UpgradeVerification['counts']>): Record<string, number> {
    const named: Record<string, number> = {
        [`${AFTER}stores`]: counts.stores,
        [`${AFTER}markets`]: counts.markets,
        [`${AFTER}salesChannels`]: counts.salesChannels,
    };
    if (counts.sellerListings !== null) {
        named[`${AFTER}sellerListings`] = counts.sellerListings;
    }
    for (const [code, orders] of Object.entries(counts.ordersByStore)) {
        named[`${AFTER}ordersByStore.${code}`] = orders;
    }
    return named;
}

/**
 * Compares the counts of the migrated database with the prediction of a saved preview. Only what
 * the Channels migration writes is compared. A Seller Listing count that the preview could not
 * predict is not compared.
 */
export function compareWithPreview(
    saved: Record<string, number>,
    current: Record<string, number>,
): Omit<NonNullable<UpgradeVerifyOutput['comparison']>, 'file'> {
    const predicted = Object.fromEntries(Object.entries(saved).filter(([name]) => name.startsWith(AFTER)));
    const counted = Object.fromEntries(
        Object.entries(current).filter(([name]) => name !== `${AFTER}sellerListings` || name in predicted),
    );
    return compareCounts(predicted, counted);
}
