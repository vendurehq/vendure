import { type Browser, expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

import { ScopeFixtures } from '../utils/scope-fixtures.js';

import { collectionJourney, createNavigationData, type NavigationData } from './harness/navigation-flows.js';
import { stepMetrics } from './harness/navigation-metrics.js';
import { revision, type Sample, sampleCount, writeReport } from './harness/navigation-report.js';
import type { Timeline } from './harness/recorder.js';

/**
 * Checks what the navigation harness does when a part of it fails: it must delete its data, restore
 * the languages, report the first error and keep the results. The Admin API answers are made here, so nothing changes
 * for the specs that run at the same time.
 */

/** A request to the Admin API: its first field and its variables. */
interface Call {
    field: string;
    variables: any;
}

const { gql } = ScopeFixtures.prototype;

test.afterEach(() => {
    ScopeFixtures.prototype.gql = gql;
});

/** Answers each request of the fixtures, or throws when `fails` says so. */
function fakeAdminApi(fails: (call: Call) => boolean): Call[] {
    const calls: Call[] = [];
    let lastId = 0;
    ScopeFixtures.prototype.gql = async (query: string, variables?: any) => {
        const field = /\{\s*(\w+)/.exec(query)?.[1] ?? '';
        const call = { field, variables };
        calls.push(call);
        if (fails(call)) throw new Error(`${field} failed`);
        const id = `${field}-${++lastId}`;
        switch (field) {
            case 'createProductVariants':
                return { createProductVariants: [{ id }] };
            case 'stockLocations':
            case 'zones':
                return { [field]: { items: [{ id }] } };
            case 'globalSettings':
                return { globalSettings: { availableLanguages: ['en'] } };
            default:
                return { [field]: { id } };
        }
    };
    return calls;
}

const inputs = (calls: Call[], field: string) => calls.filter(c => c.field === field).map(c => c.variables);
const isRoot = ({ field, variables }: Call) => field === 'createCollection' && !variables.input.parentId;

test('a set-up that fails deletes what it made and reports the cause', async ({ browser }) => {
    let roots = 0;
    const calls = fakeAdminApi(call => isRoot(call) && ++roots === 2);

    await expect(createNavigationData(browser, 'Nav fake')).rejects.toThrow('createCollection failed');

    expect(inputs(calls, 'deleteCollection')).toHaveLength(1);
    expect(inputs(calls, 'deleteProduct')).toHaveLength(inputs(calls, 'createProduct').length);
});

test('the clean-up tries every step, and restores the languages', async ({ browser }) => {
    const calls = fakeAdminApi(({ field }) => field === 'updateGlobalSettings' || field.startsWith('delete'));
    const data = await createNavigationData(browser, 'Nav fake');
    await expect(data.addGermanScope()).rejects.toThrow('updateGlobalSettings failed');

    await expect(data.cleanUp()).rejects.toThrow('deleteCollection failed');

    expect(inputs(calls, 'deleteCollection')).toEqual([{ id: data.parentA.id }, { id: data.parentB.id }]);
    expect(inputs(calls, 'updateGlobalSettings').map(v => v.input.availableLanguages)).toEqual([
        ['en', 'de'],
        ['en'],
    ]);
    expect(inputs(calls, 'deleteProduct')).toEqual(data.products.map(({ id }) => ({ id })));
});

test('a journey that fails reports its own error when the tree cannot be restored', async () => {
    let restored = 0;
    const named = (id: string) => ({ id, name: id });
    const parent = (id: string) => ({
        ...named(id),
        children: Array.from({ length: 25 }, (_, i) => named(`${id}-${i}`)),
    });
    const data = {
        parentA: parent('A'),
        parentB: parent('B'),
        restoreTree: () => {
            restored++;
            return Promise.reject(new Error('restore failed'));
        },
    } as unknown as NavigationData;
    // The document is ready at once, and the first step after it fails
    const page = {
        addInitScript: async () => undefined,
        goto: async () => undefined,
        waitForFunction: async () => undefined,
        evaluate: async () => ({
            record: { origin: 0, frames: [{ t: 0, ready: true, rowCount: 0 }], requests: [] },
            timeline: { specs: [], frames: [] },
        }),
        locator: () => {
            throw new Error('journey failed');
        },
    };
    const browser = {
        newContext: async () => ({ newPage: async () => page, close: async () => undefined }),
    } as unknown as Browser;
    const scope = { name: 'fake', language: 'en', storageState: { cookies: [], origins: [] } };

    await expect(collectionJourney(browser, data, scope, 0)).rejects.toThrow('journey failed');
    expect(restored).toBe(1);
});

for (const value of [undefined, '', 'abc', '0', '-1', '1.5']) {
    test(`NAVIGATION_SAMPLES=${value} is refused`, () => {
        expect(() => sampleCount(value)).toThrow('NAVIGATION_SAMPLES must be a whole number from 1');
    });
}

const record = {
    origin: 100,
    frames: [{ t: 0, fullPage: false, section: 0, busy: false, ready: true, rowsInPlace: true, rowCount: 1 }],
    requests: [],
    end: { url: '/', scrollTop: 0, focus: 'none', rows: [] },
};

test('the revision comes from the environment', () => {
    expect(revision({ NAVIGATION_REVISION: 'measured', GITHUB_SHA: 'ci' })).toBe('measured');
    expect(revision({ GITHUB_SHA: 'ci' })).toBe('ci');
    expect(revision({ NAVIGATION_REVISION: '' })).toBe('unknown');
    expect(revision({})).toBe('unknown');
});

test('the report has the samples that passed and counts the ones that failed', ({}, testInfo) => {
    const dir = testInfo.outputPath('report');
    const timeline = { specs: [], frames: [] } as unknown as Timeline;
    const step = {
        step: 'Open',
        before: record.end,
        record,
        timeline,
        metrics: stepMetrics(record, timeline),
    };
    const samples: Sample[] = [
        { sample: 1, condition: 'Products', at: '', load: 2, steps: [step] },
        { sample: 2, condition: 'Products', at: '', load: 4, failure: 'Not ready' },
    ];
    writeReport(dir, ['Products'], samples, { revision: 'measured' });

    expect(fs.readFileSync(path.join(dir, 'summary.md'), 'utf8')).toContain('| Products | Open | 1 |');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'environment.json'), 'utf8'))).toMatchObject({
        revision: 'measured',
        load: { min: 2, max: 4 },
        failures: 1,
    });
    expect(fs.readdirSync(path.join(dir, 'traces'))).toHaveLength(2);
});

test('the movement of the table leaves out the table of the page before', () => {
    const frame = (t: number, path: string, column: string, y: number, sidebar = 0) => ({
        t,
        path,
        a: { sidebar: [sidebar, 0], toolbar: [0, y], [`header:${column}`]: [0, y + 50], row: [y + 90] },
    });
    const timeline = {
        specs: [
            { key: 'sidebar', props: ['x', 'y'] },
            { key: 'toolbar', props: ['x', 'y'] },
            { key: 'header', props: ['x', 'y'] },
            { key: 'row', props: ['y'] },
        ],
        frames: [
            frame(90, '/products', 'Name', 80),
            // The new path, but still the old table
            frame(110, '/products/1', 'Name', 80),
            frame(120, '/products/1', 'Price', 900),
            frame(130, '/products/1', 'Price', 907, 3),
        ],
    } as unknown as Timeline;

    expect(stepMetrics(record, timeline)).toMatchObject({ tableMovePx: 7, shellMovePx: 3 });
});
