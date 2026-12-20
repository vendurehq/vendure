import {
    unknownUpgradeStepDecisions,
    UPGRADE_STEP_PREVIEW_SEVERITIES,
    UpgradeStep,
    UpgradeStepDecisions,
    upgradeStepOptions,
    UpgradeStepPreview,
} from '@vendure/common/lib/upgrade-steps';
import type { QueryRunner } from 'typeorm';

import { requireFromProject } from '../../../../shared/project-core.js';
import { DECISIONS_FILE_NAME } from '../decisions-file.js';
import type { Finding } from '../preflight.js';
import { errorMessage } from '../upgrade.errors.js';

import type { UpgradePreviewOutput } from './upgrade-preview.schema.js';

/** The section of the preview of the upgrade steps of the plugins, by the name of `--only`. */
export const PLUGIN_STEPS_SECTION = 'plugin-steps';

const DOCS_PLUGIN_STEPS =
    'https://docs.vendure.io/guides/developer-guide/migrating-from-v3/plugin-upgrade-steps';

/**
 * The codes of the findings about the upgrade steps of the plugins. A finding that the preview of
 * a step returns has the code `<package>:<code>` instead. Stable: add codes, never change or reuse one.
 */
export const PLUGIN_STEP_CODES = {
    /** The module of a step cannot be loaded, or does not export the step or its preview. */
    stepMissing: 'plugin-step-missing',
    /** The preview of a step threw, or returned something that is not a preview. */
    previewFailed: 'plugin-step-preview-failed',
    /** `pluginSteps` of the decisions file names a step that no installed package declares. */
    decisionsUnknown: 'plugin-step-decisions-unknown',
} as const;

type PluginStepPreviews = NonNullable<UpgradePreviewOutput['previews']['pluginSteps']>;

/**
 * Runs the preview export of each upgrade step that the plugins declare, on the read-only
 * connection, with the options the migration will call the step with. It loads each module of a
 * step from the project, and checks that it exports the step. A step without a preview is listed
 * with no summary. A preview that fails is a warning: the step itself may still work.
 */
export async function previewPluginSteps(
    steps: UpgradeStep[],
    queryRunner: QueryRunner,
    decisions: UpgradeStepDecisions | undefined,
    cwd: string,
): Promise<{ previews: PluginStepPreviews; findings: Finding[] }> {
    const previews: PluginStepPreviews = [];
    const findings: Finding[] = [];
    const unknown = unknownUpgradeStepDecisions(steps, decisions);
    if (unknown.length) {
        findings.push({
            code: PLUGIN_STEP_CODES.decisionsUnknown,
            severity: 'warning',
            message:
                `"pluginSteps" in ${DECISIONS_FILE_NAME} gives options to steps that no installed package ` +
                `declares: ${unknown.join(', ')}. The upgrade does not use them.`,
            fix: {
                description: 'Correct the name of the package or of the step export, or remove the entry',
            },
            docs: DOCS_PLUGIN_STEPS,
        });
    }
    for (const step of steps) {
        const entry: PluginStepPreviews[number] = {
            package: step.package,
            export: step.export,
            phase: step.phase,
            ...(step.description ? { description: step.description } : {}),
            summary: null,
            findings: [],
        };
        previews.push(entry);
        const name = `${step.export} of ${step.import}`;
        let module: Record<string, unknown>;
        try {
            module = requireFromProject<Record<string, unknown>>(step.import, cwd);
        } catch (e) {
            findings.push(stepMissing(step, `${step.import} cannot be loaded: ${errorMessage(e)}`));
            continue;
        }
        if (typeof module[step.export] !== 'function') {
            findings.push(stepMissing(step, `${step.import} has no function export "${step.export}"`));
            continue;
        }
        if (!step.preview) {
            continue;
        }
        const preview = module[step.preview];
        if (typeof preview !== 'function') {
            findings.push(stepMissing(step, `${step.import} has no function export "${step.preview}"`));
            continue;
        }
        let result: unknown;
        try {
            result = await preview(queryRunner, upgradeStepOptions(step, decisions) ?? {});
        } catch (e) {
            findings.push(previewFailed(step, `The preview of ${name} failed: ${errorMessage(e)}`));
            continue;
        }
        if (!isStepPreview(result)) {
            findings.push(
                previewFailed(step, `The preview of ${name} did not return { summary, findings? }`),
            );
            continue;
        }
        entry.summary = result.summary;
        entry.findings = (result.findings ?? []).map(f => stepFinding(step, f));
        findings.push(...entry.findings);
    }
    return { previews, findings };
}

function isStepPreview(value: unknown): value is UpgradeStepPreview {
    const preview = value as UpgradeStepPreview | null;
    return (
        typeof preview === 'object' &&
        preview !== null &&
        typeof preview.summary === 'string' &&
        (preview.findings === undefined ||
            (Array.isArray(preview.findings) &&
                preview.findings.every(
                    f =>
                        typeof f?.code === 'string' &&
                        typeof f.message === 'string' &&
                        UPGRADE_STEP_PREVIEW_SEVERITIES.includes(f.severity),
                )))
    );
}

/** A finding of the preview of a step: its code gets the name of the package. */
function stepFinding(
    step: UpgradeStep,
    finding: NonNullable<UpgradeStepPreview['findings']>[number],
): Finding {
    const example = JSON.stringify({ pluginSteps: { [step.package]: { [step.export]: {} } } });
    return {
        code: `${step.package}:${finding.code}`,
        severity: finding.severity,
        message: finding.message,
        ...(finding.severity === 'decision'
            ? {
                  fix: {
                      description: `Give the step the option it needs in "pluginSteps" of ${DECISIONS_FILE_NAME}: ${example}`,
                  },
              }
            : {}),
        docs: DOCS_PLUGIN_STEPS,
    };
}

function stepMissing(step: UpgradeStep, message: string): Finding {
    return {
        code: PLUGIN_STEP_CODES.stepMissing,
        severity: 'blocker',
        message:
            `${step.package} declares the upgrade step ${step.export}, but ${message}. The upgrade migration ` +
            'that calls it would fail.',
        fix: { description: `Reinstall ${step.package}, or report the problem to its authors` },
        docs: DOCS_PLUGIN_STEPS,
    };
}

function previewFailed(step: UpgradeStep, message: string): Finding {
    return {
        code: PLUGIN_STEP_CODES.previewFailed,
        severity: 'warning',
        message: `${message}. The preview does not show what the step of ${step.package} will change.`,
        docs: DOCS_PLUGIN_STEPS,
    };
}
