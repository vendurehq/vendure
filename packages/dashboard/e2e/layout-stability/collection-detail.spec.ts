import { BREADCRUMB_FONT_SWAP } from './harness/analyze.js';
import { TABLE, waitForList } from './harness/anchors.js';
import { expect, test } from './harness/fixtures.js';
import { holdUntilPageSkeleton, PAGINATION_FONT_SWAP } from './harness/page-skeleton.js';
import type { AnchorSpec } from './harness/recorder.js';
import { forEachOrder, type LayoutContext, settle } from './harness/scenario.js';

/**
 * The Collection page must not move while it loads: the page skeleton has the
 * cards of the page, and each saved filter draws a skeleton row of its own
 * height, so the cards below it, such as Contents, keep their place. See
 * ../README.md#layout-stability.
 */

const MAIN = 'main[data-slot="app-shell-main"]';
const BLOCK_CARD = ':is([data-slot="card"], [data-slot="data-table"])';

const COLLECTION_ANCHORS: AnchorSpec[] = [
    {
        key: 'card',
        display: 'card',
        // The outermost cards: a loaded DataTable card has the slot `data-table`, its
        // skeleton is a `card` around a plain `data-table`. The Platform promotion
        // card is left out: the skeleton leaves it out, and it appears at the
        // bottom of its column without moving the cards above.
        selector: `${MAIN} ${BLOCK_CARD}:not(${BLOCK_CARD} *):not(:has([data-testid="platform-promotion-page-card"]))`,
        props: ['x', 'y', 'width', 'height'],
        each: 'index',
    },
    {
        // The header cells of the Contents table, by position: the page skeleton's
        // cells have no text. A column indent that arrives with the rows moves them.
        key: 'column',
        display: 'Contents header cell',
        selector: `${MAIN} ${TABLE} thead th`,
        props: ['x', 'y', 'width', 'height'],
        each: 'index',
    },
];

/** Opens the first Collection of the list. The e2e Collections have facet value filters. */
async function openFirstCollection(ctx: LayoutContext) {
    await ctx.page.goto('/collections');
    await waitForList(ctx.page);
    await ctx.page.locator(`${TABLE} [data-slot="data-table-row-link"]`).first().click();
    await ctx.page.waitForURL(/\/collections\/[^/]+$/);
    await ctx.page.getByTestId('page-heading').waitFor();
    await settle(ctx);
    // Load the page once more: the filter name widths are stored while the page
    // settles, and the measured reload must find them in storage.
    await ctx.page.reload();
    await ctx.page.getByTestId('page-heading').waitFor();
    await settle(ctx);
}

test.describe('Collection detail layout at 1440', () => {
    test.use({
        viewport: { width: 1440, height: 900 },
        // A function: Playwright reads an array here as a [value, options] pair.
        anchors: async ({}, use) => use(COLLECTION_ANCHORS),
    });
    test.describe.configure({ timeout: 300_000 });

    // OSS-1716 (https://linear.app/vendure/issue/OSS-1716): on a slow machine the router drew
    // the page skeleton, and its cards did not have the sizes of the page's cards (Contents:
    // 656 → 325.5px). A saved filter's skeleton row must also have the height of the loaded row.
    test('cold reload', async ({ layout }) => {
        const runs = await forEachOrder(layout, {
            name: 'cold reload (collection)',
            prepare: async ctx => {
                if (!/\/collections\/[^/]+$/.test(new URL(ctx.page.url()).pathname))
                    await openFirstCollection(ctx);
            },
            // Hold the Collection until the router draws the page skeleton, so every run
            // measures the skeleton becoming the page, as a slow machine shows it.
            trigger: async ctx => {
                await ctx.page.reload({ waitUntil: 'commit' });
                await holdUntilPageSkeleton(ctx, 'CollectionDetail');
            },
            // The web font swaps at document start and moves the breadcrumb and the pagination
            // label sideways (OSS-1720). The cards and the header cells have no allowance.
            allow: [...BREADCRUMB_FONT_SWAP, ...PAGINATION_FONT_SWAP],
        });
        // The Contents table requests its variants once the page is drawn. Without this, a
        // run that ended on the page skeleton would pass.
        for (const run of runs) expect(run.released).toContain('CollectionContentsList');
        await expect(layout.page.locator('[data-skeleton="detail"]')).toHaveCount(0);
    });
});
