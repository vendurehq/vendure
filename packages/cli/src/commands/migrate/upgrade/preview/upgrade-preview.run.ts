import { CommandContext, fail, failed, incomplete, isErrorResult } from '@vendure/common/lib/command';
import type { UpgradePreviewOptions } from '@vendure/core';
import fs from 'node:fs';
import path from 'node:path';

import { loadUpgradePreviews } from '../../../../shared/upgrade-previews/upgrade-previews.js';
import { detectUpgradeState } from '../phase.js';
import { runPreflight } from '../preflight.js';
import { openUpgradeTarget } from '../upgrade-target.js';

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
        return fail(previewFailed, { message: e instanceof Error ? e.message : String(e) });
    }
    let saved: Record<string, number> | undefined;
    if (input.compare) {
        const counts = readSavedCounts(path.resolve(ctx.cwd, input.compare));
        if (isErrorResult(counts)) {
            return counts;
        }
        saved = counts;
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
    const sections = input.only?.length
        ? [...new Set(input.only)]
        : (Object.keys(PREVIEW_SECTIONS) as PreviewSection[]);
    let result: Omit<UpgradePreviewOutput, 'outputFile' | 'comparison'>;
    try {
        ctx.progress('Reading the database');
        const { reader, queryRunner } = target.connection;
        const state = await detectUpgradeState(reader);
        if (state.phase !== 'v3') {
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
        const module = await loadUpgradePreviews();
        const poolForChannel =
            decisions.customerPools && module.customerPoolPreset
                ? module.customerPoolPreset(decisions.customerPools)
                : undefined;
        const options: UpgradePreviewOptions = {
            only: sections.map(section => PREVIEW_SECTIONS[section]),
            ...(answered.defaultChannelAssignments
                ? { defaultChannelAssignments: answered.defaultChannelAssignments }
                : {}),
            ...(answered.sellerChannels ? { sellerChannels: answered.sellerChannels } : {}),
            ...(decisions.entities ? { entities: decisions.entities } : {}),
            ...(poolForChannel ? { poolForChannel } : {}),
        };
        ctx.progress('Running the previews');
        const previews = (await module.runUpgradePreviews(
            queryRunner,
            options,
        )) as UpgradePreviewOutput['previews'];
        result = {
            database: target.database,
            sections,
            previews,
            findings: [
                ...preflight.findings,
                ...previewFindings(previews, answered, module.customerPoolPreset !== undefined),
            ],
            counts: previewCounts(previews),
            decisions: {
                file: target.decisions.file,
                exists: target.decisions.exists,
                entitiesSource: target.decisions.entitiesSource,
            },
        };
    } catch (e) {
        return fail(previewFailed, { message: e instanceof Error ? e.message : String(e) });
    } finally {
        await target.connection.close();
    }
    const output: UpgradePreviewOutput = {
        ...result,
        ...(saved && input.compare
            ? {
                  comparison: {
                      file: path.resolve(ctx.cwd, input.compare),
                      ...compareCounts(saved, result.counts),
                  },
              }
            : {}),
    };
    if (input.output) {
        const file = path.resolve(ctx.cwd, input.output);
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, `${JSON.stringify(output, null, 2)}\n`);
        } catch (e) {
            return fail(outputUnwritable, { file, message: e instanceof Error ? e.message : String(e) });
        }
        output.outputFile = file;
    }
    if (output.findings.some(f => f.severity === 'blocker') || output.comparison?.matches === false) {
        return failed(output);
    }
    const open = output.findings.filter(f => f.severity === 'decision');
    return open.length ? incomplete(open.map(decisionNeed), output) : output;
}

/**
 * The counts of a preview saved with `--output`, or of the `--json` envelope of the command.
 */
export function readSavedCounts(file: string) {
    let parsed: unknown;
    try {
        parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    } catch (e) {
        return fail(compareInvalid, { file, message: e instanceof Error ? e.message : String(e) });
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
            message: 'it has no "counts". Save a preview with --output, then compare with it',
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
}): Record<string, 'store' | 'seller' | 'seller-and-store'> | undefined {
    const overrides: Record<string, 'store' | 'seller' | 'seller-and-store'> = {};
    const lists: Array<[string[] | undefined, 'store' | 'seller' | 'seller-and-store']> = [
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
