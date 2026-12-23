import { ErrorResult, fail } from '@vendure/common/lib/command';
import type { V4UpgradeVerification } from '@vendure/core/upgrade';

import { describeError } from '../../../../shared/describe-error.js';
import { withCoreRunningInCli } from '../../../../shared/project-core.js';
import { detectUpgradeState, isBeforeSchema, UpgradeState } from '../phase.js';
import { Finding, PREFLIGHT_CODES, runPreflight } from '../preflight.js';
import { configOfTarget, V4ProjectCore } from '../upgrade-core.js';
import type { UpgradeTarget } from '../upgrade-target.js';

import { verifyFailed, verifyNotUpgraded } from './upgrade-verify.errors.js';
import {
    compareWithPreview,
    legacyChannelTables,
    verifyCounts,
    verifyFindings,
} from './upgrade-verify.findings.js';
import type { UpgradeVerifyOutput } from './upgrade-verify.schema.js';

/** What the read-only connection of the target shows of an upgraded database. */
export interface UpgradedDatabase {
    state: UpgradeState & { phase: UpgradeVerifyOutput['phase'] };
    /** The preflight findings that still apply after the upgrade has started. */
    preflight: Finding[];
    pendingMigrations: string[] | null;
    legacyTables: string[];
}

/**
 * Reads the phase, the preflight and the v3 tables of the target. It refuses a database on which
 * the upgrade has not started. The caller closes the connection.
 */
export async function readUpgradedDatabase(target: UpgradeTarget): Promise<UpgradedDatabase | ErrorResult> {
    const { reader } = target.connection;
    const state = await detectUpgradeState(reader);
    if (isBeforeSchema(state.phase) || state.phase === 'empty') {
        return fail(verifyNotUpgraded, { phase: state.phase });
    }
    const preflight = await runPreflight({
        db: reader,
        phase: state.phase,
        database: target.database,
        decisions: target.decisions,
        config: target.config,
        coreVersion: target.coreVersion,
    });
    return {
        state: state as UpgradedDatabase['state'],
        // Every phase after the run asks for its own consent
        preflight: preflight.findings.filter(f => f.code !== PREFLIGHT_CODES.backupConsent),
        pendingMigrations: preflight.pendingMigrations,
        legacyTables: legacyChannelTables(await reader.tables()),
    };
}

/**
 * Runs the checks of the project's v4 core on the database of the target, unless migrations are
 * pending, and compares the counts with the saved preview.
 */
export async function verifyUpgradedDatabase(
    core: V4ProjectCore,
    target: UpgradeTarget,
    database: UpgradedDatabase,
    saved?: { file: string; counts: Record<string, number> },
): Promise<UpgradeVerifyOutput | ErrorResult> {
    let verification: V4UpgradeVerification | null = null;
    // The checks would report the changes of the migrations that have not run yet
    if (!database.pendingMigrations?.length && target.project) {
        try {
            const config = configOfTarget(target.project);
            verification = await withCoreRunningInCli(() =>
                core.verifyV4UpgradeOfDatabase(config, {
                    v4Upgrade: target.decisions.decisions,
                    v4UpgradeEntities: target.decisions.packageEntities,
                }),
            );
        } catch (e) {
            return fail(verifyFailed, { message: describeError(e) });
        }
    }
    const counts = verification?.counts ? verifyCounts(verification.counts) : null;
    const comparison =
        saved && counts ? { file: saved.file, ...compareWithPreview(saved.counts, counts) } : undefined;
    const { state } = database;
    return {
        database: target.database,
        phase: state.phase,
        steps: state.steps,
        findings: [
            ...database.preflight,
            ...verifyFindings({
                state,
                pendingMigrations: database.pendingMigrations,
                verification,
                legacyTables: database.legacyTables,
                comparison,
            }),
        ],
        pendingMigrations: database.pendingMigrations,
        schemaChanges: verification?.schemaChanges ?? null,
        deferredSchemaChanges: verification?.deferredSchemaChanges ?? null,
        dataMigrations: verification?.dataMigrations ?? null,
        counts,
        ...(comparison ? { comparison } : {}),
        skuConflicts: verification?.skuConflicts ?? null,
        legacyTables: database.legacyTables,
    };
}

/** Whether a finding stops the upgrade: it fails verify, and finish refuses to run. */
export function hasBlocker(output: Pick<UpgradeVerifyOutput, 'findings'>): boolean {
    return output.findings.some(f => f.severity === 'blocker');
}
