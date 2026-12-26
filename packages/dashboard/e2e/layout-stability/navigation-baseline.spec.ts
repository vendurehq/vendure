import { type Browser, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    CHILD_COUNT,
    collectionJourney,
    createNavigationData,
    type NavigationScope,
    PRODUCT_COUNT,
    productJourney,
    PRODUCTS_PER_PAGE,
} from './harness/navigation-flows.js';
import { percentile, type StepMetrics, type StepResult, summaryTable } from './harness/navigation-metrics.js';

/**
 * Takes the timings of the navigation baseline. It is a measurement, not a gate: a sample that fails
 * is reported and the run goes on. It runs only with NAVIGATION_SAMPLES=<n> (see
 * playwright.config.ts). See ./NAVIGATION_BASELINE.md.
 */

const SAMPLES = Number(process.env.NAVIGATION_SAMPLES);
const DELAYS_MS = [0, 750];

interface Sample {
    sample: number;
    condition: string;
    at: string;
    /** Load average of the last minute, to see the contention on the machine. */
    load: number;
    steps?: StepResult[];
    failure?: string;
    [behavior: string]: unknown;
}

test('navigation baseline', async ({ browser }, testInfo) => {
    test.setTimeout(6 * 60 * 60_000);
    const dir = process.env.NAVIGATION_OUTPUT ?? testInfo.outputPath('navigation-baseline');
    fs.mkdirSync(path.join(dir, 'traces'), { recursive: true });
    const write = (file: string, value: unknown) =>
        fs.writeFileSync(path.join(dir, file), JSON.stringify(value, null, 1));

    const data = await createNavigationData(browser, `Nav ${Date.now().toString(36)}`);
    const germanStore = await data.addGermanStore();
    const conditions = DELAYS_MS.flatMap(delay => [
        {
            name: `Products, ${data.allStores.name}, +${delay} ms`,
            run: run(productJourney, data.allStores, delay),
        },
        {
            name: `Collections, ${data.allStores.name}, +${delay} ms`,
            run: run(collectionJourney, data.allStores, delay),
        },
        {
            name: `Collections, ${germanStore.name}, +${delay} ms`,
            run: run(collectionJourney, germanStore, delay),
        },
    ]);
    function run<T extends { steps: StepResult[] }>(
        journey: (b: Browser, d: typeof data, s: NavigationScope, delayMs: number) => Promise<T>,
        scope: NavigationScope,
        delayMs: number,
    ) {
        return () => journey(browser, data, scope, delayMs);
    }

    const samples: Sample[] = [];
    try {
        // One sample of each condition in turn, so that a busy minute does not fall on one of them
        for (let sample = 1; sample <= SAMPLES; sample++) {
            for (const condition of conditions) {
                const base = {
                    sample,
                    condition: condition.name,
                    at: new Date().toISOString(),
                    load: Math.round(os.loadavg()[0] * 100) / 100,
                };
                try {
                    samples.push({ ...base, ...(await condition.run()) });
                } catch (error) {
                    samples.push({ ...base, failure: String((error as Error).message) });
                }
            }
            console.log(`sample ${sample}/${SAMPLES}, ${samples.filter(s => s.failure).length} failures`);
            // Without the frames, which the traces of the chosen samples keep
            write(
                'samples.json',
                samples.map(s => ({ ...s, steps: s.steps?.map(({ step, metrics }) => ({ step, metrics })) })),
            );
        }
    } finally {
        await data.cleanUp();
    }

    const rows: Array<{ condition: string; step: string; metrics: StepMetrics[] }> = [];
    for (const { name } of conditions) {
        const good = samples.filter(s => s.condition === name && s.steps);
        good[0]?.steps?.forEach(({ step }, i) =>
            rows.push({ condition: name, step, metrics: good.map(s => s.steps![i].metrics) }),
        );
        if (!good.length) continue;
        // The median and the slowest sample by the sum of their steps, with every frame and request
        const total = (s: Sample) => s.steps!.reduce((sum, step) => sum + step.metrics.readyMs, 0);
        const median = percentile(good.map(total), 50);
        const slug = name.replace(/\W+/g, '-').toLowerCase();
        write(
            `traces/${slug}-median.json`,
            good.find(s => total(s) === median),
        );
        write(`traces/${slug}-slow.json`, [...good].sort((x, y) => total(y) - total(x))[0]);
    }
    const loads = samples.map(s => s.load);
    write('environment.json', {
        revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        browser: `${browser.browserType().name()} ${browser.version()}`,
        viewport: testInfo.project.use.viewport,
        fixture: {
            products: PRODUCT_COUNT,
            productsPerPage: PRODUCTS_PER_PAGE,
            parents: 2,
            children: CHILD_COUNT,
        },
        samplesPerCondition: SAMPLES,
        cpus: os.cpus().length,
        load: { min: Math.min(...loads), median: percentile(loads, 50), max: Math.max(...loads) },
        failures: samples.filter(s => s.failure).length,
    });
    fs.writeFileSync(path.join(dir, 'summary.md'), summaryTable(rows));
    console.log(`Navigation baseline: ${dir}`);
});
