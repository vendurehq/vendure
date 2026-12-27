import { expect, test } from '@playwright/test';

import {
    CHILD_COUNT,
    CHILD_PAGE_SIZE,
    collectionJourney,
    createNavigationData,
    loadMoreLabel,
    type NavigationData,
    productJourney,
} from './harness/navigation-flows.js';

/**
 * One run of each journey of the navigation baseline: product list, detail and Back, and a
 * Collection tree that is expanded, changed and reopened. The checks are on what the user sees, not
 * on timings, which depend on the machine. `navigation-baseline.spec.ts` takes the timings, and runs
 * the tree in a Store in German too. This file does not: a new Store or language changes the pages
 * that other specs measure at the same time. See ./NAVIGATION_BASELINE.md.
 */
test.describe('Navigation journeys', () => {
    test.describe.configure({ mode: 'serial', timeout: 180_000 });

    let data: NavigationData;

    test.beforeAll(async ({ browser }, testInfo) => {
        // A retry runs the setup again, and the names must not repeat
        data = await createNavigationData(browser, `Nav ${testInfo.workerIndex}${Date.now().toString(36)}`);
    });

    test.afterAll(() => data?.cleanUp());

    test('Back from a product restores the filtered and sorted page', async ({ browser }) => {
        const { steps, restored } = await productJourney(browser, data, data.allStores, 0);
        expect(steps).toHaveLength(5);
        expect(restored).toMatchObject({ url: true, rows: true, scope: true });
        expect(restored.scrollAfter).toBe(restored.scrollBefore);
        expect(restored.focusBefore).toContain('row ');
        expect(restored.focusAfter).toBe(restored.focusBefore);
        const back = steps.find(s => s.step.startsWith('Back'));
        const url = new URL(back?.record.end.url ?? '', 'http://localhost');
        expect(url.searchParams.get('page')).toBe('2');
        expect(url.searchParams.get('sort')).toBe('name');
        expect(url.searchParams.get('filters')).toContain(data.prefix);
        expect(url.searchParams.get('filters')).toContain('enabled');
    });

    test('a moved child is where the server has it', async ({ browser }) => {
        const { restored, counts, rejectedMove } = await collectionJourney(browser, data, data.allStores, 0);
        expect(restored).toMatchObject({ url: true, rows: true, scope: true });
        expect(counts).toMatchObject({
            loadedBefore: CHILD_COUNT,
            // Parent A goes back to its first page. Change this when the tree keeps the loaded children.
            loadedAfter: CHILD_PAGE_SIZE,
            loadMoreAfter: [`(${loadMoreLabel(CHILD_COUNT - 1)})`, `(${loadMoreLabel(CHILD_COUNT + 1)})`],
            serverA: CHILD_COUNT - 1,
            serverB: CHILD_COUNT + 1,
            matchesServer: true,
            rowsMatchServer: true,
        });
        expect(rejectedMove).toMatchObject({
            orderRestored: true,
            serverUnchanged: true,
            retryMatchesServer: true,
        });
        expect(rejectedMove.toasts.join()).toContain('Failed to update collection position');
    });
});
