import { DEFAULT_STORE_ID } from '../constants.js';
import { startInDefaultStore } from '../utils/scope-fixtures.js';

import { type AllowRule, BREADCRUMB_FONT_SWAP } from './harness/analyze.js';
import { TABLE, waitForList } from './harness/anchors.js';
import { expect, test } from './harness/fixtures.js';
import type { ResponseRewrite } from './harness/network.js';
import type { AnchorSpec } from './harness/recorder.js';
import { forEachOrder, type LayoutContext, settle } from './harness/scenario.js';

/**
 * A detail page loads into a skeleton of its own layout: the columns of its
 * cards are where the page puts them, from the first frame.
 * Card heights are left out here: a table inside a card draws its skeleton
 * rows before it knows its row count, which is the DataTable's to keep still.
 * See ../README.md#layout-stability.
 */

// The pages are measured in the default Store, whose first rows they open
test.beforeEach(async ({ page, browser }) => {
    await startInDefaultStore(page, browser);
});

const MAIN = 'main[data-slot="app-shell-main"]';
const BLOCK_CARD = ':is([data-slot="card"], [data-slot="data-table"])';
/** The first card of the main column, in the page and in its skeleton. */
const MAIN_CARD = `[data-column="main"] > ${BLOCK_CARD}:first-child`;

const DETAIL_ANCHORS: AnchorSpec[] = [
    {
        key: 'card',
        display: 'card',
        // The outermost cards: a loaded DataTable card has the slot `data-table`, its
        // skeleton is a `card` around a plain `data-table`.
        selector: `${MAIN} ${BLOCK_CARD}:not(${BLOCK_CARD} *)`,
        props: ['x', 'width'],
        each: 'index',
    },
];

/** Layout shifts inside a DataTable when its rows arrive: its column widths and footer. The DataTable work owns them. */
const tableRowsArrive = (operation: string): AllowRule => ({
    node: /(data-slot="(table-head|card-footer)"\]|th(:nth-child\(\d+\))?)$/,
    label: new RegExp(`^released: ${operation}$`),
});

/** The asset of a relation custom field, when its asset query returns. */
const RELATION_ASSET_ARRIVES: AllowRule = {
    node: /> img(:nth-child\(\d+\))?$/,
    label: /^released: GetAssetsForRelationSelector$/,
};

/** A customer's order, which fills the order table of the Customer page. */
const WITH_AN_ORDER: ResponseRewrite = data => {
    const date = '2026-01-01T12:00:00.000Z';
    const order = {
        id: 'T_1',
        createdAt: date,
        updatedAt: date,
        type: 'Regular',
        code: 'E2EORDER00000001',
        orderPlacedAt: date,
        state: 'PaymentSettled',
        total: 100000,
        totalWithTax: 120000,
        currencyCode: 'USD',
        storeId: DEFAULT_STORE_ID,
    };
    return { ...data, customer: { ...data.customer, orders: { items: [order], totalItems: 1 } } };
};

/** A customer without addresses, so the order table and the card below it are in the window. */
const WITHOUT_ADDRESSES: ResponseRewrite = data => ({
    ...data,
    customer: { ...data.customer, addresses: [] },
});

/** A second Store, so a Store-scoped custom field names the Store whose value it holds. */
const WITH_TWO_STORES: ResponseRewrite = data => {
    const [store] = data.stores.items;
    const items = [store, { ...store, id: 'T_second', code: 'second-store' }];
    return { ...data, stores: { items, totalItems: items.length } };
};

/**
 * The detail pages to check, each opened from the first row of its list or at
 * its own path, with the moves that belong to other components. The Collection
 * page has its own spec (collection-detail.spec.ts). The Asset page is left out:
 * the e2e data has no assets.
 */
const PAGES: Array<{
    name: string;
    list?: string;
    /** The search params of the list, which the link to the page keeps. */
    search?: string;
    path?: string;
    /** Answers with more than the e2e data holds, by operation. */
    rewrites?: Record<string, ResponseRewrite>;
    allow?: AllowRule[];
}> = [
    { name: 'Product', list: '/products', allow: [RELATION_ASSET_ARRIVES] },
    // The top bar names the Store of the link
    {
        name: 'Product in a Store',
        list: '/products',
        search: `?store=${DEFAULT_STORE_ID}`,
        allow: [RELATION_ASSET_ARRIVES],
    },
    // OSS-1710 — the assets are in the main card, and its skeleton keeps their place.
    { name: 'Product Variant', list: '/product-variants' },
    // The Store picker in the top bar names the Store of the link
    {
        name: 'Product Variant in a Store',
        list: '/product-variants',
        search: `?store=${DEFAULT_STORE_ID}`,
        rewrites: { ScopeStores: WITH_TWO_STORES },
    },
    { name: 'Facet', list: '/facets', allow: [tableRowsArrive('FacetValueList')] },
    {
        name: 'Customer',
        list: '/customers',
        rewrites: { GetCustomerDetail: WITHOUT_ADDRESSES, GetCustomerOrderList: WITH_AN_ORDER },
    },
    { name: 'Administrator', list: '/administrators' },
    // OSS-1710 — the profile picture is in the main column.
    { name: 'Profile', path: '/profile' },
];

async function openFirstDetail(ctx: LayoutContext, list: string) {
    await ctx.page.goto(list);
    await waitForList(ctx.page);
    await ctx.page.locator(`${TABLE} [data-slot="data-table-row-link"]`).first().click();
    await ctx.page.waitForURL(url => url.pathname.split('/').filter(Boolean).length > 1);
    await ctx.page.getByTestId('page-heading').waitFor();
    await settle(ctx);
}

async function openDetail(ctx: LayoutContext, path: string) {
    await ctx.page.goto(path);
    await ctx.page.getByTestId('page-heading').waitFor();
    await settle(ctx);
}

test.describe('Detail page layout at 1440', () => {
    test.use({
        viewport: { width: 1440, height: 900 },
        // A function: Playwright reads an array here as a [value, options] pair.
        anchors: async ({}, use) => use(DETAIL_ANCHORS),
    });
    test.describe.configure({ timeout: 300_000 });

    for (const { name, list, search = '', path, rewrites = {}, allow } of PAGES) {
        test(`${name}, cold reload`, async ({ layout }) => {
            for (const [operation, rewrite] of Object.entries(rewrites)) {
                layout.network.rewrite(operation, rewrite);
            }
            await forEachOrder(layout, {
                name: `cold reload (${name})`,
                prepare: async ctx => {
                    const { pathname } = new URL(ctx.page.url());
                    if (path && !pathname.endsWith(path)) await openDetail(ctx, path);
                    if (list && !pathname.startsWith(`${list}/`))
                        await openFirstDetail(ctx, `${list}${search}`);
                },
                trigger: ({ page }) => page.reload({ waitUntil: 'commit' }),
                allow: [...(allow ?? []), ...BREADCRUMB_FONT_SWAP],
            });
        });
    }
});

// OSS-1612 — with no assets, the Assets field has the height of its skeleton, so the main card
// keeps its height when the page loads. Variant T_1 has no assets in the e2e data. It opens from
// the variant list, which has no main column, so the first main card measured is the skeleton.
// The router draws the skeleton only when the variant query takes over 200 ms, so the query is
// held until the skeleton main card is on the page.
test.describe('Product Variant main card height at 1440', () => {
    test.use({
        viewport: { width: 1440, height: 900 },
        anchors: async ({}, use) =>
            use([
                {
                    key: 'main-card',
                    display: 'main card',
                    selector: `${MAIN} ${MAIN_CARD}`,
                    props: ['x', 'y', 'width', 'height'],
                },
            ]),
    });
    test.describe.configure({ timeout: 300_000 });

    const VARIANT_LINK = `${TABLE} a[href$="/product-variants/T_1"]`;
    const VARIANT_SEARCH = 'Laptop 13 inch 8GB';

    test('no assets, open from the list', async ({ layout }) => {
        // With several content languages, the main card has a row with the language select
        const languages = ['en', 'de'];
        layout.network.rewrite('GetServerConfig', data => ({
            ...data,
            globalSettings: { ...data.globalSettings, availableLanguages: languages },
        }));
        layout.network.rewrite('ActiveScope', ({ activeScope }) => ({
            activeScope: {
                ...activeScope,
                market: activeScope.market && { ...activeScope.market, availableLanguageCodes: languages },
            },
        }));
        const results = await forEachOrder(layout, {
            name: 'open (Product Variant, no assets)',
            prepare: async ctx => {
                await ctx.page.goto('/product-variants');
                await waitForList(ctx.page);
                // T_1 is on the first page before the search applies, so the link alone does not
                // show that the search ran. The search waits 500 ms after the last key, and `settle`
                // can end before that: the list query would then start during the trigger, be held,
                // and its release would keep the skeleton up after the variant is released.
                const searched = ctx.page.waitForResponse(
                    response =>
                        response.url().includes('/admin-api') &&
                        (response.request().postData() ?? '').includes(`"contains":"${VARIANT_SEARCH}"`),
                );
                await ctx.page
                    .getByRole('textbox', { name: /^Search/ })
                    .first()
                    .fill(VARIANT_SEARCH);
                await searched;
                await ctx.page.locator(VARIANT_LINK).first().waitFor();
                await settle(ctx);
            },
            trigger: async ({ page }) => {
                await page.locator(VARIANT_LINK).first().click();
                await page.locator(`[data-skeleton="detail"] ${MAIN_CARD}`).waitFor();
                // The router keeps the skeleton up for a minimum time (`defaultPendingMinMs` in
                // src/app/main.tsx). A release within it draws the page by a timer the harness
                // does not wait for, and the run would end on the skeleton.
                await page.waitForTimeout(1_000);
            },
            allow: BREADCRUMB_FONT_SWAP,
        });
        // The skeleton was measured: the main card is there while the variant is held. The page
        // was drawn: its form requests the tax categories. Without these, a run that never drew
        // the skeleton, or one that ended on it, would pass.
        for (const { timeline, released } of results) {
            // Only the click's own requests are held: the variant, then what its page asks for.
            expect(released[0]).toBe('ProductVariantDetail');
            expect(released).not.toContain('ProductVariantList');
            expect(released).toContain('TaxCategories');
            const loaded = timeline.frames.findIndex(f => f.label === 'released: ProductVariantDetail');
            const skeleton = timeline.frames.slice(0, loaded).some(f => f.a['main-card']);
            expect(skeleton, 'main card in the skeleton').toBe(true);
        }
    });
});
