import { expect, type Page, type Route, test } from '@playwright/test';

/**
 * A reload of a list draws three screens while the Admin API is slow: the boot screen of
 * index.html, the list page with its loading rows, and the loaded list. The boot screen draws only
 * the list card's frame and toolbar strip, which are the same on every list, so nothing it drew
 * moves when the page takes over. The test holds the requests, so each screen shows however fast
 * the machine is. See ../README.md#layout-stability.
 */

const ADMIN_API = /\/admin-api(\?|$)/;

type Box = { x: number; y: number; width: number; height: number };
type Frame = { card: Box; toolbarBottom: number };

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

/** The boot screen's list card and the bottom of its toolbar strip. */
function bootFrame(page: Page): Promise<Frame> {
    return page.evaluate(() => {
        const card = document.querySelector('#boot-splash .boot-list')!.getBoundingClientRect();
        const toolbar = document.querySelector('#boot-splash .boot-toolbar')!.getBoundingClientRect();
        return { card: card.toJSON(), toolbarBottom: toolbar.bottom };
    });
}

/** The page's list card and the bottom of its toolbar: the top of the column-name row. */
function pageFrame(page: Page): Promise<Frame> {
    return page.evaluate(() => {
        const card = document.querySelector('[data-slot="app-shell-main"] [data-slot="data-table"]')!;
        return {
            card: card.getBoundingClientRect().toJSON(),
            toolbarBottom: card.querySelector('thead > tr')!.getBoundingClientRect().top,
        };
    });
}

/** The boot card keeps its place and width, and the toolbar strip ends where the page's toolbar ends. */
function expectSameFrame(boot: Frame, page: Frame, what: string) {
    // The boot card is 1px wider than the page's card.
    for (const key of ['x', 'y', 'width'] as const) {
        expect(Math.abs(boot.card[key] - page.card[key]), `${what} card ${key}`).toBeLessThanOrEqual(1.5);
    }
    expect(Math.abs(boot.toolbarBottom - page.toolbarBottom), `${what} toolbar bottom`).toBeLessThanOrEqual(
        0.5,
    );
}

const lists = [
    { path: '/products', query: 'ProductList', rowHeight: 66 },
    { path: '/product-variants', query: 'ProductVariantList', rowHeight: 66 },
    { path: '/customers', query: 'GetCustomerList', rowHeight: 48 },
];

test.describe('Boot screen of a list at 1440', () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    for (const list of lists) {
        // OSS-1777 — the boot screen drew 48px rows and a footer where the page draws 66px rows, so the
        // rows and the footer moved when the app took over
        test(`a reload of ${list.path} moves nothing the boot screen drew`, async ({ page }) => {
            await page.goto(list.path);
            const card = page.locator('[data-slot="app-shell-main"] [data-slot="data-table"]');
            await expect(card.locator('[data-slot="data-table-skeleton-line"]')).toHaveCount(0);
            await expect(card.locator('tbody > tr').first()).toBeVisible();

            const held = await holdRequests(page, list.query);
            await page.reload({ waitUntil: 'commit' });

            // 1. The boot screen, while the app waits for its first requests.
            await expect(page.locator('#boot-splash .boot-list')).toBeVisible();
            // No column names, rows or footer: their place depends on the list.
            await expect(page.locator('#boot-splash .boot-list > *')).toHaveCount(1);
            const boot = await bootFrame(page);

            // 2. The list page with its loading rows, while the list query waits.
            held.releaseAll();
            await expect(page.locator('#boot-splash')).toHaveCount(0);
            await expect(card.locator('[data-slot="data-table-skeleton-line"]').first()).toBeVisible();
            const skeleton = await pageFrame(page);

            // 3. The loaded list.
            held.releaseList();
            await expect(card.locator('[data-slot="data-table-skeleton-line"]')).toHaveCount(0);
            const loaded = await pageFrame(page);
            const rowHeight = await card
                .locator('tbody > tr')
                .first()
                .evaluate(row => Math.round(row.getBoundingClientRect().height));

            expectSameFrame(boot, skeleton, 'skeleton');
            expectSameFrame(boot, loaded, 'loaded');
            expect(rowHeight).toBe(list.rowHeight);
        });
    }
});
