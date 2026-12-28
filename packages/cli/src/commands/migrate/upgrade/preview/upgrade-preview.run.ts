import {
    CommandContext,
    ErrorResult,
    fail,
    failed,
    incomplete,
    isErrorResult,
} from '@vendure/common/lib/command';
import {
    MergedUpgradeEntity,
    UPGRADE_ENTITY_SKIP,
    type SellerChannelKind,
} from '@vendure/common/lib/upgrade-steps';
import type { UpgradePreviewOptions } from '@vendure/core/upgrade';
import fs from 'node:fs';
import path from 'node:path';

import { describeError } from '../../../../shared/describe-error.js';
import {
    loadUpgradePreviews,
    UpgradePreviewModule,
} from '../../../../shared/upgrade-previews/upgrade-previews.js';
import { upgradeEntityMapping } from '../decisions-file.js';
import { detectUpgradeState, isBeforeSchema } from '../phase.js';
import { runPreflight } from '../preflight.js';
import { hasBeforeSchemaSteps, openUpgradeTarget, UpgradeTarget } from '../upgrade-target.js';
import { errorMessage } from '../upgrade.errors.js';

import { PLUGIN_STEPS_SECTION, previewPluginSteps } from './plugin-step-previews.js';
import { compareInvalid, outputUnwritable, previewFailed, previewNotV3 } from './upgrade-preview.errors.js';
import {
    compareCounts,
    decisionNeed,
    PreviewDecisions,
    previewCounts,
    previewFindings,
} from './upgrade-preview.findings.js';
import {
    PREVIEW_SECTIONS,
    PreviewSection,
    UpgradePreviewInput,
    UpgradePreviewOutput,
} from './upgrade-preview.schema.js';

/**
 * Previews the upgrade of a v3 database to v4, without changing anything: the preflight checks,
 * then every read-only preview of `@vendure/core` v4, which the CLI bundles, so that it runs with
 * the v3 project's own packages. The decisions file gives the options the migration will get, and
 * the flags override them. A decision that the preview needs and the decisions file does not
 * answer is a person need, so the run is `incomplete` until it is answered.
 */
export async function run(input: UpgradePreviewInput, ctx: CommandContext) {
    let sellerChannels: PreviewDecisions['sellerChannels'];
    try {
        sellerChannels = sellerChannelOverrides(input);
    } catch (e) {
        return fail(previewFailed, { message: describeError(e) });
    }
    const compareFile = input.compare ? path.resolve(ctx.cwd, input.compare) : undefined;
    const saved = compareFile ? readSavedCounts(compareFile) : undefined;
    if (isErrorResult(saved)) {
        return saved;
    }
    const target = await openUpgradeTarget(input, ctx, { configWithDbUrl: true });
    if (isErrorResult(target)) {
        return target;
    }
    const { decisions } = target.decisions;
    const answered: PreviewDecisions = {
        decisions,
        defaultChannelAssignments: input.defaultChannelAssignments ?? decisions.defaultChannelAssignments,
        sellerChannels: sellerChannels ?? decisions.sellerChannels,
    };
    let output: UpgradePreviewOutput;
    try {
        const result = await readPreviews(target, answered, input.only, ctx);
        if (isErrorResult(result)) {
            return result;
        }
        output = result;
    } catch (e) {
        return fail(previewFailed, { message: describeError(e) });
    } finally {
        await target.connection.close();
    }
    if (compareFile && saved) {
        output.comparison = { file: compareFile, ...compareCounts(saved, output.counts) };
    }
    if (input.out) {
        const file = path.resolve(ctx.cwd, input.out);
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, `${JSON.stringify(output, null, 2)}\n`);
        } catch (e) {
            return fail(outputUnwritable, { file, message: errorMessage(e) });
        }
        output.outputFile = file;
    }
    return previewResult(output);
}

/**
 * Runs the preflight and the previews of the sections on the open, read-only connection. It
 * refuses a database which is not a v3 database. `generate` runs it too, and refuses to write the
 * migrations on a blocker or an open decision.
 */
export async function readPreviews(
    target: UpgradeTarget,
    answered: PreviewDecisions,
    only: PreviewSection[] | undefined,
    ctx: CommandContext,
): Promise<UpgradePreviewOutput | ErrorResult> {
    ctx.progress('Reading the database');
    const { reader, queryRunner } = target.connection;
    const state = await detectUpgradeState(reader, { beforeSchemaSteps: hasBeforeSchemaSteps(target) });
    if (!isBeforeSchema(state.phase)) {
        return fail(previewNotV3, { phase: state.phase });
    }
    const preflight = await runPreflight({
        db: reader,
        phase: state.phase,
        database: target.database,
        decisions: target.decisions,
        config: target.config,
        coreVersion: target.coreVersion,
    });
    const sections = only?.length
        ? [...new Set(only)]
        : ([...Object.keys(PREVIEW_SECTIONS), PLUGIN_STEPS_SECTION] as PreviewSection[]);
    const coreSections = sections.filter(
        (section): section is keyof typeof PREVIEW_SECTIONS => section !== PLUGIN_STEPS_SECTION,
    );
    const { entities } = upgradeEntityMapping(target.decisions);
    let previews: UpgradePreviewOutput['previews'] = {};
    if (coreSections.length) {
        const module = await loadUpgradePreviews();
        ctx.progress('Running the previews');
        previews = await module.runUpgradePreviews(
            queryRunner,
            previewOptions(coreSections, answered, module, entities),
        );
    }
    const pluginSteps = sections.includes(PLUGIN_STEPS_SECTION)
        ? await previewPluginSteps(target.upgradeSteps, queryRunner, answered.decisions.pluginSteps, ctx.cwd)
        : undefined;
    if (pluginSteps) {
        previews.pluginSteps = pluginSteps.previews;
    }
    return {
        database: target.database,
        sections,
        previews,
        findings: [
            ...preflight.findings,
            ...previewFindings(previews, answered),
            ...(pluginSteps?.findings ?? []),
        ],
        counts: previewCounts(previews),
        decisions: {
            file: target.decisions.file,
            exists: target.decisions.exists,
            entitiesSource: target.decisions.entitiesSource,
        },
        pluginEntities: entities,
    };
}

/** The options of `runUpgradePreviews()`: the sections, and the decisions the migration gets. */
function previewOptions(
    sections: Array<keyof typeof PREVIEW_SECTIONS>,
    answered: PreviewDecisions,
    module: UpgradePreviewModule,
    entities: MergedUpgradeEntity[],
): UpgradePreviewOptions {
    const { decisions } = answered;
    const migrated = entities.flatMap(e =>
        e.shape === UPGRADE_ENTITY_SKIP
            ? []
            : [[e.entity, { shape: e.shape, channelJoinTable: e.channelJoinTable }] as const],
    );
    const poolForChannel = decisions.customerPools
        ? module.customerPoolPreset(decisions.customerPools)
        : undefined;
    return {
        only: sections.map(section => PREVIEW_SECTIONS[section]),
        ...(answered.defaultChannelAssignments
            ? { defaultChannelAssignments: answered.defaultChannelAssignments }
            : {}),
        ...(answered.sellerChannels ? { sellerChannels: answered.sellerChannels } : {}),
        // The preview connection has no entity metadata, so pass the join table of each entity. A
        // skipped entity has nothing to preview
        ...(migrated.length ? { entities: Object.fromEntries(migrated) } : {}),
        ...(poolForChannel ? { poolForChannel } : {}),
    };
}

/**
 * A blocker or counts that differ from the saved preview fail the run. Otherwise an open decision
 * makes it `incomplete`, with a person need for each.
 */
function previewResult(output: UpgradePreviewOutput) {
    if (output.findings.some(f => f.severity === 'blocker') || output.comparison?.matches === false) {
        return failed(output);
    }
    const open = output.findings.filter(f => f.severity === 'decision');
    return open.length ? incomplete(open.map(decisionNeed), output) : output;
}

/**
 * The counts of a preview saved with `--out`, or of the `--json` envelope of the command.
 */
export function readSavedCounts(file: string) {
    let parsed: unknown;
    try {
        parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    } catch (e) {
        return fail(compareInvalid, { file, message: errorMessage(e) });
    }
    const record = parsed as { counts?: unknown; output?: { counts?: unknown } } | null;
    const counts = record?.counts ?? record?.output?.counts;
    if (
        !counts ||
        typeof counts !== 'object' ||
        Array.isArray(counts) ||
        Object.values(counts).some(value => typeof value !== 'number')
    ) {
        return fail(compareInvalid, {
            file,
            message: 'it has no "counts". Save a preview with --out, then compare with it',
        });
    }
    return counts as Record<string, number>;
}

/**
 * The `sellerChannels` option of `migrateChannelsFromV3()` from the flags, one Channel code per
 * flag. A code given two kinds is an error. An unknown code is an error of the preview.
 */
export function sellerChannelOverrides(input: {
    seller?: string[];
    sellerAndStore?: string[];
    store?: string[];
}): Record<string, SellerChannelKind> | undefined {
    const overrides: Record<string, SellerChannelKind> = {};
    const lists: Array<[string[] | undefined, SellerChannelKind]> = [
        [input.seller, 'seller'],
        [input.sellerAndStore, 'seller-and-store'],
        [input.store, 'store'],
    ];
    for (const [codes, kind] of lists) {
        for (const code of (codes ?? []).map(c => c.trim()).filter(Boolean)) {
            if (overrides[code] && overrides[code] !== kind) {
                throw new Error(`The Channel "${code}" is given two kinds: ${overrides[code]} and ${kind}`);
            }
            overrides[code] = kind;
        }
    }
    return Object.keys(overrides).length ? overrides : undefined;
}
