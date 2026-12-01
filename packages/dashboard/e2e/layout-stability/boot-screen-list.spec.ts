import { expect, type Page, type Route, test } from '@playwright/test';

/**
 * A reload of a list draws three screens while the Admin API is slow: the boot screen of
 * index.html, the list page with its loading rows, and the loaded list. The rows, the column-name
 * row and the footer keep their place and size across the three. The test holds the requests, so
 * each screen shows however fast the machine is. See ../README.md#layout-stability.
 */

const ADMIN_API = /\/admin-api(\?|$)/;

type Box = { x: number; y: number; width: number; height: number };
type Frame = { rows: Box[]; head: Box; footer: Box; columns: number; search: Box; actions: Box };

/**
 * Holds every Admin API request until `releaseAll`, then only those named `list` until
 * `releaseList`.
 */
async function holdRequests(page: Page, list: string) {
    let holdAll = true;
    let holdList = true;
    const waiting: Array<{ name: string; route: Route }> = [];
    await page.route(ADMIN_API, route => {
        const query: string = route.request().postDataJSON()?.query ?? '';
        const name = /\b(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? '';
        if (holdAll || (holdList && name === list)) {
            waiting.push({ name, route });
        } else {
            void route.continue();
        }
    });
    const release = (which: (name: string) => boolean) => {
        for (const held of waiting.splice(0)) {
            if (which(held.name)) void held.route.continue();
            else waiting.push(held);
        }
    };
    return {
        releaseAll: () => {
            holdAll = false;
            release(name => name !== list);
        },
        releaseList: () => {
            holdList = false;
            release(() => true);
        },
    };
}

/** The first three rows, the column-name row and the footer of the boot screen's list. */
function bootFrame(page: Page): Promise<Frame> {
    return page.evaluate(() => {
        const box = (element: Element | null) => {
            const { x, y, width, height } = element!.getBoundingClientRect();
            return { x, y, width, height };
        };
        const list = document.querySelector('#boot-splash .boot-list')!;
        return {
            rows: Array.from(list.querySelectorAll('.boot-row:not(.boot-row-head, .boot-footer)'))
                .slice(0, 3)
                .map(box),
            head: box(list.querySelector('.boot-row-head')),
            footer: box(list.querySelector('.boot-footer')),
            // One block per column name.
            columns: list.querySelectorAll('.boot-row-head > .boot-bone').length,
            search: box(list.querySelector('.boot-toolbar > .boot-input')),
            actions: box(list.querySelector('.boot-toolbar > .boot-button')),
        };
    });
}

/** The same boxes of the page's list. */
function pageFrame(page: Page): Promise<Frame> {
    return page.evaluate(() => {
        const box = (element: Element | null) => {
            const { x, y, width, height } = element!.getBoundingClientRect();
            return { x, y, width, height };
        };
        const card = document.querySelector('[data-slot="app-shell-main"] [data-slot="data-table"]')!;
        return {
            rows: Array.from(card.querySelectorAll('tbody > tr')).slice(0, 3).map(box),
            head: box(card.querySelector('thead > tr')),
            footer: box(card.querySelector('[data-slot="card-footer"]')),
            columns: Array.from(card.querySelectorAll('thead th')).filter(th => th.textContent?.trim())
                .length,
            search: box(card.querySelector('[data-slot="card-header"] [data-slot="input"]')),
            actions: box(card.querySelector('[data-slot="card-header"] [data-slot="button-group"]')),
        };
    });
}

/** Two boxes are within `px` of each other on every side. */
function expectNear(actual: Box, expected: Box, px: number, what: string) {
    for (const key of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(actual[key] - expected[key]), `${what} ${key}`).toBeLessThanOrEqual(px);
    }
}

/** The vertical place and size of each box: the axis that moves when rows change height. */
function vertical(frame: Frame) {
    const v = (b: Box) => ({ y: Math.round(b.y), height: Math.round(b.height) });
    return { rows: frame.rows.map(v), head: v(frame.head), footer: Math.round(frame.footer.y) };
}

test.describe('Boot screen of a list at 1440', () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    // OSS-1777 — the boot screen drew 48px rows where the Product list draws 66px rows, so the rows
    // and the footer moved when the app took over
    test('a reload of the Product list keeps its rows and footer from the boot screen to the loaded list', async ({
        page,
    }) => {
        // The visit before the reload: the page stores the shape of its list.
        await page.goto('/products');
        const card = page.locator('[data-slot="app-shell-main"] [data-slot="data-table"]');
        await expect(card.locator('tbody > tr')).toHaveCount(10);
        await expect(card.locator('[data-slot="data-table-skeleton-line"]')).toHaveCount(0);

        const held = await holdRequests(page, 'ProductList');
        await page.reload({ waitUntil: 'commit' });

        // 1. The boot screen, while the app waits for its first requests.
        // The rows fill in once the parser reaches the script after the list.
        await expect(
            page.locator('#boot-splash .boot-list .boot-row:not(.boot-row-head, .boot-footer)').first(),
        ).toBeVisible();
        const boot = await bootFrame(page);
        expect(boot.rows).toHaveLength(3);

        // 2. The list page with its loading rows, while the list query waits.
        held.releaseAll();
        await expect(page.locator('#boot-splash')).toHaveCount(0);
        await expect(card.locator('[data-slot="data-table-skeleton-line"]').first()).toBeVisible();
        const skeleton = await pageFrame(page);

        // 3. The loaded list.
        held.releaseList();
        await expect(card.locator('[data-slot="data-table-skeleton-line"]')).toHaveCount(0);
        await expect(card.locator('tbody > tr')).toHaveCount(10);
        const loaded = await pageFrame(page);

        expect(vertical(boot)).toEqual(vertical(skeleton));
        expect(vertical(skeleton)).toEqual(vertical(loaded));
        expect(boot.columns).toBe(skeleton.columns);
        // The boot card is 1px wider than the page's card, so the end-aligned toolbar moves by 1px.
        expectNear(boot.search, skeleton.search, 1.5, 'search field');
        expectNear(boot.actions, skeleton.actions, 1.5, 'filter buttons');
        for (const frame of [boot, skeleton, loaded]) {
            expect(frame.rows.map(row => Math.round(row.height))).toEqual([66, 66, 66]);
        }
    });
});
