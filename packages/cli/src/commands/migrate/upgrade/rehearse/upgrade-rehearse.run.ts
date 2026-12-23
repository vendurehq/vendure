import {
    CommandContext,
    ErrorResult,
    fail,
    failed,
    incomplete,
    isErrorResult,
    isFailedResult,
    isIncompleteResult,
} from '@vendure/common/lib/command';
import type { OrderPricingBackfillPreview } from '@vendure/core/upgrade';

import { describeError } from '../../../../shared/describe-error.js';
import { withCoreRunningInCli } from '../../../../shared/project-core.js';
import { run as runFinish } from '../finish/upgrade-finish.run.js';
import type { UpgradeFinishOutput } from '../finish/upgrade-finish.schema.js';
import { detectUpgradeState, isBeforeSchema } from '../phase.js';
import type { Finding } from '../preflight.js';
import { previewFailed } from '../preview/upgrade-preview.errors.js';
import { readPreviews } from '../preview/upgrade-preview.run.js';
import type { UpgradePreviewOutput } from '../preview/upgrade-preview.schema.js';
import { runUpgrade, RunUpgradeHooks, RunUpgradeOutput } from '../run/upgrade-run.run.js';
import { configOfTarget, loadV4RehearseCore, V4ProjectCore } from '../upgrade-core.js';
import { openUpgradeTarget } from '../upgrade-target.js';
import { databaseUnreadable } from '../upgrade.errors.js';
import { hasBlocker, readUpgradedDatabase, verifyUpgradedDatabase } from '../verify/verify-upgrade.js';

import { openRehearsalTarget, RehearsalTarget } from './rehearse-target.js';
import {
    alreadyUpgraded,
    backfillOptions,
    estimateUnavailable,
    round,
    timed,
} from './upgrade-rehearse.findings.js';
import type { UpgradeRehearseInput, UpgradeRehearseOutput } from './upgrade-rehearse.schema.js';

/** The class name of the order pricing backfill migration, which the estimate is taken before. */
const BACKFILL_CLASS = /^V4UpgradeOrderPricingBackfill\d+$/;

/** What the rehearsal has done so far, from which its output is made. */
interface Rehearsal {
    database: RehearsalTarget['database'];
    generated: string[];
    migrationsRan: string[];
    migrationSeconds: UpgradeRehearseOutput['migrationSeconds'];
    log: UpgradeRehearseOutput['log'];
    findings: Finding[];
    estimate?: OrderPricingBackfillPreview;
    /** Whether the upgrade kept the v3 tables, so that finish had to remove them. */
    rolling: boolean;
    finish: UpgradeRehearseOutput['finish'];
    nothingToDo: boolean;
}

/**
 * Rehearses the upgrade on a copy of the database: it does what `run` does there, then `finish`
 * when the upgrade keeps the v3 tables, and then `verify`, which compares the counts with the
 * preview of the copy before the upgrade. It estimates the order pricing backfill after the
 * schema migration, before the backfill runs, and times the backfill itself. The host has
 * already checked the `rehearseCopy` consent.
 *
 * It opens only the database of `--db-url`, which it refuses when it is the database of the
 * config. Every phase it calls runs on that connection.
 */
export async function run(input: UpgradeRehearseInput, ctx: CommandContext) {
    const target = await openRehearsalTarget(input, ctx);
    if (isErrorResult(target)) {
        return target;
    }
    const core = loadV4RehearseCore('rehearse', target, ctx.cwd);
    if (isErrorResult(core)) {
        await target.connection.close();
        return core;
    }
    const read = await readCopy(target, ctx);
    if (isErrorResult(read)) {
        return read;
    }
    const { previews } = read;
    const rehearsal: Rehearsal = {
        database: target.database,
        generated: [],
        migrationsRan: [],
        migrationSeconds: [],
        log: [],
        findings: [],
        rolling: false,
        finish: null,
        nothingToDo: false,
    };
    const times = new Map<string, number>();
    const hooks: RunUpgradeHooks = {
        onMigration: ({ migration, state }) => {
            if (state === 'started') {
                times.set(migration, performance.now());
            } else {
                rehearsal.migrationSeconds.push({
                    migration,
                    seconds: round((performance.now() - (times.get(migration) ?? performance.now())) / 1000),
                });
            }
        },
    };

    const first = settle(
        await runUpgrade(input, ctx, { ...hooks, pauseBefore: name => BACKFILL_CLASS.test(name) }),
        rehearsal,
    );
    if ('final' in first) {
        return first.final;
    }
    let ran = first.output;
    if (ran.pausedBefore) {
        // The schema is v4 and no order is converted yet: the backfill can be measured on a sample
        ctx.progress('Estimating the order pricing backfill');
        try {
            rehearsal.estimate = await withCoreRunningInCli(() =>
                core.previewOrderPricingBackfillOfDatabase(configOfTarget(target.project), {
                    ...backfillOptions(target.decisions.decisions, previews?.previews.orderPricing),
                    ...(input.sampleOrders ? { sampleOrders: input.sampleOrders } : {}),
                }),
            );
        } catch (e) {
            rehearsal.findings.push(estimateUnavailable(describeError(e)));
        }
        const second = settle(await runUpgrade(input, ctx, hooks), rehearsal);
        if ('final' in second) {
            return second.final;
        }
        ran = second.output;
    }

    rehearsal.rolling = ran.phase === 'finish-pending';
    if (rehearsal.rolling) {
        ctx.progress('Removing the v3 tables of the copy');
        const finished = await runFinish(
            {
                config: input.config,
                dbUrl: input.dbUrl,
                decisions: input.decisions,
                out: input.out,
            },
            ctx,
        );
        if (isErrorResult(finished)) {
            return finished;
        }
        const result = isFailedResult(finished) ? finished.output : finished;
        rehearsal.finish = {
            migrationFile: result.migrationFile,
            migrationsRan: result.migrationsRan,
            notApplied: result.notApplied,
        };
    }
    rehearsal.nothingToDo = !rehearsal.migrationsRan.length && !rehearsal.finish?.migrationsRan.length;
    if (rehearsal.nothingToDo) {
        rehearsal.findings.push(alreadyUpgraded());
    }

    ctx.progress('Checking the upgraded copy');
    const verified = await verifyCopy(input, ctx, core, previews?.counts);
    if (isErrorResult(verified)) {
        return verified;
    }
    const { findings, ...verify } = verified;
    const { database: _database, ...checks } = verify;
    const output = outputOf(rehearsal, checks, [...rehearsal.findings, ...findings], previews);
    return hasBlocker(output) ? failed(output) : output;
}

/** The phase of the copy, and when it is a v3 database, its previews, which the upgrade is compared with. */
async function readCopy(
    target: RehearsalTarget,
    ctx: CommandContext,
): Promise<{ previews: UpgradePreviewOutput | undefined } | ErrorResult> {
    try {
        ctx.progress('Reading the copy');
        const state = await detectUpgradeState(target.connection.reader);
        if (!isBeforeSchema(state.phase)) {
            return { previews: undefined };
        }
        const { decisions } = target.decisions;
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
        return isErrorResult(previews) ? previews : { previews };
    } catch (e) {
        return fail(previewFailed, { message: describeError(e) });
    } finally {
        // Closed before the migrations run: on SQLite, an open read would block their writes
        await target.connection.close();
    }
}

/**
 * Adds what a run of the upgrade did to the rehearsal, or returns the result that ends the
 * rehearsal: an error, a decision it needs from a person, or a refusal of the checks before the run.
 */
function settle(
    result: Awaited<ReturnType<typeof runUpgrade>>,
    rehearsal: Rehearsal,
): { output: RunUpgradeOutput } | { final: ReturnType<typeof incomplete | typeof failed> | ErrorResult } {
    if (isErrorResult(result)) {
        return { final: result };
    }
    if (isIncompleteResult(result) || isFailedResult(result)) {
        const partial = (result.output ?? undefined) as RunUpgradeOutput | undefined;
        const output = outputOf(rehearsal, null, partial?.findings ?? [], undefined, partial);
        return { final: isIncompleteResult(result) ? incomplete(result.needs, output) : failed(output) };
    }
    rehearsal.generated.push(...result.generated);
    rehearsal.migrationsRan.push(...result.migrationsRan);
    rehearsal.log.push(...result.log);
    // The findings of the checks before the run. Those of the second run are those of the first
    // once the backfill is the only migration left, so each is kept once.
    for (const finding of result.findings) {
        if (!rehearsal.findings.some(f => f.code === finding.code && f.message === finding.message)) {
            rehearsal.findings.push(finding);
        }
    }
    return { output: result };
}

/** `verify` on the copy, with the counts that the preview of the copy predicted before the upgrade. */
async function verifyCopy(
    input: UpgradeRehearseInput,
    ctx: CommandContext,
    core: V4ProjectCore,
    predicted: Record<string, number> | undefined,
) {
    const target = await openUpgradeTarget(input, ctx, { configWithDbUrl: true });
    if (isErrorResult(target)) {
        return target;
    }
    let database;
    try {
        database = await readUpgradedDatabase(target);
    } catch (e) {
        return fail(databaseUnreadable, { message: describeError(e) });
    } finally {
        await target.connection.close();
    }
    if (isErrorResult(database)) {
        return database;
    }
    return verifyUpgradedDatabase(
        core,
        target,
        database,
        predicted ? { file: 'the copy, before the upgrade', counts: predicted } : undefined,
    );
}

function outputOf(
    rehearsal: Rehearsal,
    verify: UpgradeRehearseOutput['verify'],
    findings: Finding[],
    previews: UpgradePreviewOutput | undefined,
    partial?: RunUpgradeOutput,
): UpgradeRehearseOutput {
    const backfill = rehearsal.migrationSeconds.find(m => BACKFILL_CLASS.test(m.migration));
    const { estimate } = rehearsal;
    const orders = estimate?.ordersToBackfill ?? previews?.previews.orderPricing?.orders ?? 0;
    // A project's core from before these counts does not have them in the estimate
    const detached = (key: 'detachedOrderLines' | 'detachedShippingLines' | 'detachedSurcharges') =>
        estimate?.result[key] ?? previews?.previews.orderPricing?.[key] ?? 0;
    return {
        database: rehearsal.database,
        nothingToDo: rehearsal.nothingToDo,
        rolling: rehearsal.rolling,
        generated: [...rehearsal.generated, ...(partial?.generated ?? [])],
        migrationsRan: [...rehearsal.migrationsRan, ...(partial?.migrationsRan ?? [])],
        migrationSeconds: rehearsal.migrationSeconds,
        finish: rehearsal.finish,
        orderPricing:
            estimate || backfill
                ? {
                      orders,
                      detachedShippingLines: detached('detachedShippingLines'),
                      detachedOrderLines: detached('detachedOrderLines'),
                      detachedSurcharges: detached('detachedSurcharges'),
                      estimate: estimate
                          ? {
                                ...timed(estimate.estimatedSeconds, orders),
                                sampleOrders: estimate.sample.orders,
                                workers: estimate.sample.workers,
                            }
                          : null,
                      measured: backfill ? timed(backfill.seconds, orders) : null,
                  }
                : null,
        log: [...rehearsal.log, ...(partial?.log ?? [])],
        verify,
        findings,
    };
}
