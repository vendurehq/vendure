import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { percentile, type StepMetrics, type StepResult, summaryTable } from './navigation-metrics.js';

export interface Sample {
    sample: number;
    condition: string;
    at: string;
    /** Load average of the last minute, to see the contention on the machine. */
    load: number;
    steps?: StepResult[];
    failure?: string;
    [behavior: string]: unknown;
}

/** The value of NAVIGATION_SAMPLES. Throws before the run when it is not a whole number from 1. */
export function sampleCount(value: string | undefined): number {
    const count = Number(value);
    if (!Number.isInteger(count) || count < 1) {
        throw new Error(`NAVIGATION_SAMPLES must be a whole number from 1, not "${value}"`);
    }
    return count;
}

/** The checked out commit, or `unknown`: a measurement does not need git. */
export function revision(): string {
    try {
        return execFileSync('git', ['rev-parse', 'HEAD'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
    } catch {
        return 'unknown';
    }
}

const writeJson = (dir: string, file: string, value: unknown) =>
    fs.writeFileSync(path.join(dir, file), JSON.stringify(value, null, 1));

/** Writes the numbers of the samples so far, without the frames, which the traces keep. */
export function writeSamples(dir: string, samples: Sample[]) {
    fs.mkdirSync(dir, { recursive: true });
    writeJson(
        dir,
        'samples.json',
        samples.map(s => ({ ...s, steps: s.steps?.map(({ step, metrics }) => ({ step, metrics })) })),
    );
}

/** Writes the summary, the environment and the traces of the median and the slowest samples. */
export function writeReport(
    dir: string,
    conditions: string[],
    samples: Sample[],
    environment: Record<string, unknown>,
) {
    fs.mkdirSync(path.join(dir, 'traces'), { recursive: true });
    const good = conditions.map(name => samples.filter(s => s.condition === name && s.steps));
    const rows: Array<{ condition: string; step: string; metrics: StepMetrics[] }> = good.flatMap(
        (group, c) =>
            group[0]?.steps?.map(({ step }, i) => ({
                condition: conditions[c],
                step,
                metrics: group.map(s => s.steps![i].metrics),
            })) ?? [],
    );
    // First, because it is the result
    fs.writeFileSync(path.join(dir, 'summary.md'), summaryTable(rows));

    const loads = samples.map(s => s.load);
    writeJson(dir, 'environment.json', {
        revision: revision(),
        ...environment,
        load: { min: Math.min(...loads), median: percentile(loads, 50), max: Math.max(...loads) },
        failures: samples.filter(s => s.failure).length,
    });

    // The median and the slowest sample by the sum of their steps, with every frame and request
    const total = (s: Sample) => s.steps!.reduce((sum, step) => sum + step.metrics.readyMs, 0);
    good.forEach((group, c) => {
        if (!group.length) return;
        const median = percentile(group.map(total), 50);
        const slug = conditions[c].replace(/\W+/g, '-').toLowerCase();
        writeJson(
            dir,
            `traces/${slug}-median.json`,
            group.find(s => total(s) === median),
        );
        writeJson(dir, `traces/${slug}-slow.json`, [...group].sort((x, y) => total(y) - total(x))[0]);
    });
}
