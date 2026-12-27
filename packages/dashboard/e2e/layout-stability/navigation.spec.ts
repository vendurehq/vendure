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

    test('a move in the dialog keeps the expanded branches and their loaded pages', async ({ browser }) => {
        const { allStores, parentA, parentB } = data;
        const moved = parentA.children[CHILD_COUNT - 1];
        const context = await browser.newContext({ storageState: allStores.storageState });
        try {
            const page = await context.newPage();
            const expanded = encodeURIComponent(JSON.stringify(`${parentA.id},${parentB.id}`));
            await page.goto(`/collections?perPage=100&expanded=${expanded}`);
            const rows = page.locator('tbody tr').filter({ hasText: data.prefix });
            const row = rows.filter({ hasText: moved.name });
            const loadMore = page.getByRole('button', { name: loadMoreLabel(CHILD_COUNT) });
            await expect(loadMore).toHaveCount(2);
            await loadMore.first().click();
            await row.getByRole('checkbox').click();
            await page
                .getByRole('toolbar', { name: 'Bulk actions' })
                .getByRole('button', { name: 'Actions', exact: true })
                .click();
            await page.getByRole('menuitem', { name: 'Move', exact: true }).click();
            const dialog = page.getByRole('dialog', { name: 'Move Collections' });
            await dialog.getByRole('button', { name: parentB.name, exact: true }).click();
            await dialog.getByRole('button', { name: 'Move Collections' }).click();
            await expect(dialog).toBeHidden();

            // The dialog puts the child first in its new parent, which still shows one page
            const names = [parentA, ...parentA.children.slice(0, -1), parentB, moved, ...parentB.children];
            await expect(rows.getByRole('link')).toHaveText(
                names.slice(0, CHILD_COUNT + 1 + CHILD_PAGE_SIZE).map(({ name }) => name),
            );
            expect(await data.childIds(parentB.id)).toEqual([moved, ...parentB.children].map(c => c.id));
        } finally {
            await context.close();
            await data.restoreTree();
        }
    });

    test('a moved child is where the server has it', async ({ browser }) => {
        const { restored, counts, rejectedMove } = await collectionJourney(browser, data, data.allStores, 0);
        expect(restored).toMatchObject({ url: true, rows: true, scope: true });
        expect(restored.scrollBefore).toBeGreaterThan(0);
        // Less than one row: near its end, the page can be a few pixels shorter when the rows come back
        expect(Math.abs(restored.scrollAfter - restored.scrollBefore)).toBeLessThan(30);
        expect(restored.focusBefore).toContain('row ');
        expect(restored.focusAfter).toBe(restored.focusBefore);
        expect(counts).toMatchObject({
            loadedBefore: CHILD_COUNT,
            // Parent A keeps its second page, and parent B shows the moved child with its first page
            loadedAfter: CHILD_COUNT - 1,
            loadMoreAfter: [`(${loadMoreLabel(CHILD_COUNT + 1, CHILD_PAGE_SIZE + 1)})`],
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
