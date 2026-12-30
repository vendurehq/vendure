import { expect, test, type Locator, type Page } from '@playwright/test';

import { DEFAULT_STORE_ID } from '../constants.js';

import { TABLE } from './harness/anchors.js';

// OSS-1641 — list columns take their widths from the column definitions, so the
// headers keep their place when the rows replace the skeleton rows.

test.use({ viewport: { width: 1440, height: 900 } });

/** The first seeded product, with four variants. */
const LAPTOP_ID = 'T_1';

const ROWS = `${TABLE} tbody:not([aria-busy="true"]) > tr`;

/** The x of each header's text. */
function headerTextX(headers: Locator) {
    return headers.evaluateAll(ths =>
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
async function holdListQuery(page: Page, query = 'totalItems') {
    let release!: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    await page.route('**/admin-api**', async route => {
        if (!(route.request().postData() ?? '').includes(query)) return route.continue();
        await held;
        // To the route of a test that answers the query itself, or to the server
        await route.fallback();
    });
    return release;
}

// The variants are measured in the default Store, where the price columns have values
for (const list of [
    `/product-variants?store=${DEFAULT_STORE_ID}`,
    '/customers',
    '/collections',
    '/tax-rates',
]) {
    test(`${list}: the headers keep their place when the rows arrive`, async ({ page }) => {
        await page.goto(list);
        await page.locator(ROWS).first().waitFor();
        const release = await holdListQuery(page);
        await page.reload();
        await page.locator(`${TABLE} tbody[aria-busy="true"]`).first().waitFor();
        const skeleton = await headerTextX(page.locator(`${TABLE} thead th`));
        release();
        await page.locator(ROWS).first().waitFor();
        const rows = await headerTextX(page.locator(`${TABLE} thead th`));
        expect(rows.map(h => h.text)).toEqual(skeleton.map(h => h.text));
        rows.forEach((header, i) =>
            expect(Math.abs(header.x - skeleton[i].x), header.text).toBeLessThanOrEqual(2),
        );
    });
}

/** Opens the first record of a list. */
const openFirst = (list: string) => async (page: Page) => {
    await page.goto(list);
    await page.locator(`${TABLE} [data-slot="data-table-row-link"]`).first().click();
};

// OSS-2005 — the tables of detail pages. Below the window, where a layout shift is not counted, they
// still move the cards under them.
for (const { name, open, query, header } of [
    { name: 'facet values', open: openFirst('/facets'), query: 'FacetValueList', header: 'Code' },
    {
        name: 'product options',
        open: openFirst('/option-groups'),
        query: 'ProductOptionList',
        header: 'Code',
    },
    {
        name: 'product variants',
        open: (page: Page) => page.goto(`/products/${LAPTOP_ID}`),
        query: 'ProductVariantList',
        header: 'Variant name',
    },
]) {
    test(`${name}: the table keeps its columns and its height when the rows arrive`, async ({ page }) => {
        // The list page can also have a table with this header. Wait for the query of the detail table, so
        // that the reload below does not happen on the list page.
        const firstLoad = page.waitForResponse(response =>
            (response.request().postData() ?? '').includes(`query ${query}`),
        );
        await Promise.all([firstLoad, open(page)]);
        await page.getByTestId('page-heading').waitFor();
        // The page skeleton draws a table without header text, so this is the page's own table
        const table = page.locator(TABLE).filter({ has: page.getByRole('columnheader', { name: header }) });
        const loaded = table.locator('tbody:not([aria-busy="true"]) > tr');
        await loaded.first().waitFor();
        const release = await holdListQuery(page, `query ${query}`);
        await page.reload();
        await table.locator('tbody[aria-busy="true"]').waitFor();
        const skeleton = {
            headers: await headerTextX(table.locator('thead th')),
            height: (await table.boundingBox())?.height,
        };
        release();
        await loaded.first().waitFor();
        expect({
            headers: await headerTextX(table.locator('thead th')),
            height: (await table.boundingBox())?.height,
        }).toEqual(skeleton);
    });
}

test('/promotions: a list with dates keeps its height when the rows arrive', async ({ page }) => {
    // No promotion is seeded. The list shows the start and the end, each a date with its time below it.
    const promotion = {
        id: 'T_1',
        name: 'Summer sale',
        couponCode: 'SUMMER',
        enabled: true,
        startsAt: '2026-06-01T08:00:00.000Z',
        endsAt: '2026-08-31T20:00:00.000Z',
    };
    await page.route('**/admin-api**', async route => {
        if (!(route.request().postData() ?? '').includes('query PromotionList')) return route.continue();
        const response = await route.fetch();
        const json = await response.json();
        json.data.promotions = { ...json.data.promotions, items: [promotion], totalItems: 1 };
        await route.fulfill({ response, json });
    });
    await page.goto('/promotions');
    await page.locator(ROWS).first().waitFor();
    const release = await holdListQuery(page, 'query PromotionList');
    await page.reload();
    await page.locator(`${TABLE} tbody[aria-busy="true"]`).waitFor();
    const skeleton = await page.locator(TABLE).boundingBox();
    release();
    await page.locator(ROWS).first().waitFor();
    expect((await page.locator(TABLE).boundingBox())?.height).toBe(skeleton?.height);
});

test('a cell cut to its column shows its full text in a tooltip', async ({ page }) => {
    // The token column fits a usual token, so give the first sales channel one that is too long for it.
    const longToken = 'e2e-a-token-that-is-far-too-long-for-the-token-column-of-the-channel-list';
    await page.route('**/admin-api**', async route => {
        if (!(route.request().postData() ?? '').includes('query SalesChannelList(')) return route.continue();
        const response = await route.fetch();
        const json = await response.json();
        json.data.salesChannels.items[0].token = longToken;
        await route.fulfill({ response, json });
    });
    await page.goto('/sales-channels');
    // The first row can be the heading of a Store
    const row = page
        .locator(ROWS)
        .filter({ has: page.locator('[data-slot="fit-to-column"]') })
        .first();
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

// The browser scrolled a cut name into view when its link got the focus. The router saves the position
// of one element in 100 ms, so it lost the position of the page, and Back opened the list elsewhere.
test('a cell cut to its column does not scroll', async ({ page }) => {
    await page.route('**/admin-api**', async route => {
        if (!(route.request().postData() ?? '').includes('query ProductList')) return route.continue();
        const response = await route.fetch();
        const json = await response.json();
        json.data.products.items[0].name =
            'A product with a name that is far too long for its column '.repeat(3);
        await route.fulfill({ response, json });
    });
    await page.goto('/products');
    const cell = page
        .locator(ROWS)
        .first()
        .locator('[data-slot="fit-to-column"]', { has: page.locator('[data-slot="data-table-row-link"]') });
    const scrolled = await cell.evaluate(el => {
        el.scrollLeft = 20;
        return { isCut: el.scrollWidth > el.clientWidth, scrollLeft: el.scrollLeft };
    });
    expect(scrolled).toEqual({ isCut: true, scrollLeft: 0 });
});
