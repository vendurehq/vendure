import { type Browser, test } from '@playwright/test';
import os from 'node:os';

import { withCleanUp } from '../utils/clean-up.js';

import {
    CHILD_COUNT,
    collectionJourney,
    createNavigationData,
    type NavigationScope,
    PRODUCT_COUNT,
    productJourney,
    PRODUCTS_PER_PAGE,
} from './harness/navigation-flows.js';
import type { StepResult } from './harness/navigation-metrics.js';
import {
    revision,
    type Sample,
    sampleCount,
    writeReport,
    writeSamples,
} from './harness/navigation-report.js';

/**
 * Takes the timings of the navigation baseline. It is a measurement, not a gate: a sample that fails
 * is reported and the run goes on. It runs only with NAVIGATION_SAMPLES=<n> (see
 * playwright.config.ts). See ./NAVIGATION_BASELINE.md.
 */

const DELAYS_MS = [0, 750];

test('navigation baseline', async ({ browser }, testInfo) => {
    test.setTimeout(6 * 60 * 60_000);
    const sampleTotal = sampleCount(process.env.NAVIGATION_SAMPLES);
    const dir = process.env.NAVIGATION_OUTPUT ?? testInfo.outputPath('navigation-baseline');

    const data = await createNavigationData(browser, `Nav ${Date.now().toString(36)}`);
    const measure = async () => {
        const germanStore = await data.addGermanStore();
        const run =
            <T extends { steps: StepResult[] }>(
                journey: (b: Browser, d: typeof data, s: NavigationScope, delayMs: number) => Promise<T>,
                scope: NavigationScope,
                delayMs: number,
            ) =>
            () =>
                journey(browser, data, scope, delayMs);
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

        const samples: Sample[] = [];
        // One sample of each condition in turn, so that a busy minute does not fall on one of them
        for (let sample = 1; sample <= sampleTotal; sample++) {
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
            console.log(`sample ${sample}/${sampleTotal}, ${samples.filter(s => s.failure).length} failures`);
            writeSamples(dir, samples);
        }
        // Before the clean-up, so that an error there does not lose the results
        writeReport(
            dir,
            conditions.map(c => c.name),
            samples,
            {
                revision: revision(process.env),
                browser: `${browser.browserType().name()} ${browser.version()}`,
                viewport: testInfo.project.use.viewport,
                fixture: {
                    products: PRODUCT_COUNT,
                    productsPerPage: PRODUCTS_PER_PAGE,
                    parents: 2,
                    children: CHILD_COUNT,
                },
                samplesPerCondition: sampleTotal,
                cpus: os.cpus().length,
            },
        );
        console.log(`Navigation baseline: ${dir}`);
    };
    await withCleanUp(measure, () => data.cleanUp());
});
