import { CommandContext, CommandNeed, ErrorResult, fail, isErrorResult } from '@vendure/common/lib/command';
import type { V4UpgradeDecisions } from '@vendure/common/lib/upgrade-steps';
import path from 'node:path';

import { describeError } from '../../../../shared/describe-error.js';
import { withCoreRunningInCli } from '../../../../shared/project-core.js';
import type { Finding } from '../preflight.js';
import { decisionNeed } from '../preview/upgrade-preview.findings.js';
import { readPreviews } from '../preview/upgrade-preview.run.js';
import { configOfTarget, V4ProjectCore } from '../upgrade-core.js';
import {
    BEFORE_SCHEMA_PART,
    columnsLeftAsTimestamp,
    DEFERRED_SCHEMA_PART,
    markedStatements,
    pendingUpgradeFiles,
    UPGRADE_MIGRATION_NAME,
    UpgradeFile,
} from '../upgrade-files.js';
import type { UpgradeTarget } from '../upgrade-target.js';

import { generateFailed, rollingMismatch } from './upgrade-generate.errors.js';

/** The input fields of generate and run that say what to write. */
export interface GenerateInput {
    out?: string;
    rolling?: boolean;
}

/**
 * The folder of the upgrade migrations: `--out`, or else the folder of the migrations of
 * the config.
 */
export function upgradeOutputDir(
    input: GenerateInput,
    cwd: string,
    project: NonNullable<UpgradeTarget['project']>,
): string {
    return path.resolve(cwd, input.out ?? project.migrationDir);
}

/**
 * The decisions the migrations are generated with: the decisions file, with `rolling` from
 * `--rolling` when it is given.
 */
export function upgradeDecisions(target: UpgradeTarget, input: GenerateInput): V4UpgradeDecisions {
    const { decisions } = target.decisions;
    return input.rolling === undefined ? decisions : { ...decisions, rolling: input.rolling };
}

/** Whether the migrations keep the v3 tables, which `finish` removes once every v3 server stopped. */
function isRolling(target: UpgradeTarget, input: GenerateInput): boolean {
    return upgradeDecisions(target, input).rolling === true;
}

/**
 * Whether the upgrade keeps the v3 tables. When the folder holds upgrade migrations that have not
 * run, it is what they were written with: a rolling upgrade has no `4-deferred-schema` file. The
 * decisions file and `--rolling` must then agree with them, so a run never removes the v3 tables
 * that a rolling upgrade keeps.
 */
export function upgradeRolling(
    target: UpgradeTarget,
    input: GenerateInput,
    files: UpgradeFile[],
    outputDir: string,
): boolean | ErrorResult {
    const requested = isRolling(target, input);
    // Ignore the 0-prepare migration here. It is written before the other migrations, so it cannot
    // disagree with the rolling setting of the files written later.
    if (!files.some(file => !file.applied && file.part !== BEFORE_SCHEMA_PART)) {
        return requested;
    }
    const written = !files.some(file => file.part === DEFERRED_SCHEMA_PART);
    return written === requested ? written : fail(rollingMismatch, { outputDir, written });
}

/**
 * The checks of a v3 database before its upgrade migrations are written: the preflight and the
 * findings of every preview, with the decisions of the decisions file. It reads only, on the open
 * connection of the target.
 */
export async function checkBeforeGenerate(
    target: UpgradeTarget,
    ctx: CommandContext,
): Promise<Finding[] | ErrorResult> {
    const { decisions } = target.decisions;
    try {
        const previews = await readPreviews(
            target,
            {
                decisions,
                defaultChannelAssignments: decisions.defaultChannelAssignments,
                sellerChannels: decisions.sellerChannels,
            },
            undefined,
            ctx,
        );
        return isErrorResult(previews) ? previews : previews.findings;
    } catch (e) {
        return fail(generateFailed, { message: describeError(e) });
    }
}

/**
 * What stops the migrations from being written: `blocked` on a blocker, or else a person need for
 * each decision that the decisions file does not answer, which the generated migrations would
 * otherwise get as defaults.
 */
export function generateRefusal(findings: Finding[]): { blocked: true } | { needs: CommandNeed[] } | null {
    if (findings.some(f => f.severity === 'blocker')) {
        return { blocked: true };
    }
    const open = findings.filter(f => f.severity === 'decision');
    return open.length ? { needs: open.map(decisionNeed) } : null;
}

/**
 * Writes the upgrade migrations with the project's v4 core, and returns the ones the database has
 * not applied, which are those just written. When the plugins declare `before-schema` upgrade
 * steps that have not run, that is only the `0-prepare` migration: the others are written once it
 * has run.
 */
export async function writeUpgradeMigrations(
    core: V4ProjectCore,
    target: UpgradeTarget,
    input: GenerateInput,
    { outputDir, executed }: { outputDir: string; executed: string[] },
): Promise<UpgradeFile[] | ErrorResult> {
    if (!target.project) {
        throw new Error('The upgrade migrations are generated with the config of the project');
    }
    const config = configOfTarget(target.project);
    try {
        await withCoreRunningInCli(() =>
            core.generateMigration(config, {
                name: UPGRADE_MIGRATION_NAME,
                outputDir,
                v4Upgrade: upgradeDecisions(target, input),
                v4UpgradeSteps: target.upgradeSteps,
                v4UpgradeEntities: target.decisions.packageEntities,
            }),
        );
    } catch (e) {
        return fail(generateFailed, { message: describeError(e) });
    }
    return pendingUpgradeFiles(outputDir, executed);
}

/** The code of the finding of {@link leftTimestampFindings}. Stable: never change or reuse it. */
export const TIMESTAMP_COLUMNS_LEFT = 'timestamp-columns-left';

/** The code of the finding of {@link markedStatementFindings}. Stable: never change or reuse it. */
export const ID_COLUMN_RECREATED = 'id-column-recreated';

/** A finding for the date columns that the timestamptz migration leaves, when there are any. */
export function leftTimestampFindings(files: UpgradeFile[]): Finding[] {
    const columns = files.flatMap(file => columnsLeftAsTimestamp(file.file));
    if (!columns.length) {
        return [];
    }
    return [
        {
            code: TIMESTAMP_COLUMNS_LEFT,
            severity: 'warning',
            message:
                `The timestamptz migration leaves these date columns as timestamp, because their entity ` +
                `declares that type: ${columns.join(', ')}. If the entity is a copy of one of a published ` +
                'plugin, the columns no longer match once you use the plugin.',
            fix: {
                description:
                    'Declare the dates of the copy with "type: Date", as the plugin does, or use the plugin. ' +
                    'Then delete the migrations that have not run and generate them again',
            },
            docs: 'https://docs.vendure.io/guides/developer-guide/migrating-from-v3/date-time-columns#columns-of-a-copied-plugin',
        },
    ];
}

/**
 * A finding for each statement of the upgrade migrations which drops an id column and adds it
 * again, which the generator could not leave out. `run` refuses to run them until the comment
 * above each is deleted.
 */
export function markedStatementFindings(files: UpgradeFile[]): Finding[] {
    return files
        .flatMap(file => markedStatements(file.file))
        .map(({ file, statement }) => ({
            code: ID_COLUMN_RECREATED,
            severity: 'warning' as const,
            message:
                `${path.basename(file)} drops an id column and adds it again, which deletes the data of the ` +
                `column: ${statement} The upgrade does not convert this column. To keep the data, convert it ` +
                'in a migration which runs before this one and delete both statements, or delete the ' +
                '"VENDURE_UPGRADE_CHECK" comment above it to run it as it is. "vendure migrate upgrade run" ' +
                'refuses to run the migrations until then.',
        }));
}
