import { expect, test, type Page } from '@playwright/test';

import { ScopeFixtures, startInStore } from '../utils/scope-fixtures.js';

import { TABLE } from './harness/anchors.js';

// OSS-1641 — list columns take their widths from the column definitions, so the
// headers keep their place when the rows replace the skeleton rows.

test.use({ viewport: { width: 1440, height: 900 } });

const ROWS = `${TABLE} tbody:not([aria-busy="true"]) > tr`;

/** The x of each header's text. */
function headerTextX(page: Page) {
    return page.locator(`${TABLE} thead th`).evaluateAll(ths =>
        ths.map(th => {
            const walker = document.createTreeWalker(th, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                if (!node.textContent?.trim()) continue;
                const range = document.createRange();
                range.selectNodeContents(node);
                return { text: node.textContent.trim(), x: range.getBoundingClientRect().x };
            }
            return { text: '', x: th.getBoundingClientRect().x };
        }),
    );
}

/** Holds the list query until `release` is called, so the skeleton rows stay on screen. */
async function holdListQuery(page: Page) {
    let release!: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    await page.route('**/admin-api**', async route => {
        if (!(route.request().postData() ?? '').includes('totalItems')) return route.continue();
        await held;
        await route.continue();
    });
    return release;
}

let defaultStoreId = '';

test.beforeAll(async ({ browser }) => {
    const fixtures = await ScopeFixtures.open(browser);
    try {
        defaultStoreId = await fixtures.defaultStoreId();
    } finally {
        await fixtures.cleanUp();
    }
});

for (const list of ['/product-variants', '/customers', '/collections', '/tax-rates']) {
    test(`${list}: the headers keep their place when the rows arrive`, async ({ page }) => {
        // A global admin opens in All Stores; these lists are measured in the default Store
        await startInStore(page, defaultStoreId);
        await page.goto(list);
        await page.locator(ROWS).first().waitFor();
        const release = await holdListQuery(page);
        await page.reload();
        await page.locator(`${TABLE} tbody[aria-busy="true"]`).first().waitFor();
        const skeleton = await headerTextX(page);
        release();
        await page.locator(ROWS).first().waitFor();
        const rows = await headerTextX(page);
        expect(rows.map(h => h.text)).toEqual(skeleton.map(h => h.text));
        rows.forEach((header, i) =>
            expect(Math.abs(header.x - skeleton[i].x), header.text).toBeLessThanOrEqual(2),
        );
    });
}

test('a cell cut to its column shows its full text in a tooltip', async ({ page }) => {
    // The token column fits a usual token, so give the first sales channel one that is too long for it.
    const longToken = 'e2e-a-token-that-is-far-too-long-for-the-token-column-of-the-channel-list';
    await page.route('**/admin-api**', async route => {
        if (!(route.request().postData() ?? '').includes('SalesChannelList')) return route.continue();
        const response = await route.fetch();
        const json = await response.json();
        json.data.salesChannels.items[0].token = longToken;
        await route.fulfill({ response, json });
    });
    await page.goto('/sales-channels');
    const row = page.locator(ROWS).first();
    await row.waitFor();
    const token = row.locator('[data-slot="fit-to-column"]').nth(1);
    const tooltip = page.locator('[data-slot="tooltip-content"]', {
        hasText: (await token.textContent()) ?? '',
    });
    await token.hover();
    await expect(tooltip).toBeVisible();
    // The code fits its column: no tooltip
    await row.locator('[data-slot="fit-to-column"]').first().hover();
    await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCount(0);
});
