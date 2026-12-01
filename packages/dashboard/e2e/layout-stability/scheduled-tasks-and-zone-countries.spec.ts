import { type AllowRule, BREADCRUMB_FONT_SWAP } from './harness/analyze.js';
import { LIST_PAGE_ANCHORS, TABLE, waitForList } from './harness/anchors.js';
import { expect, test } from './harness/fixtures.js';
import { forEachOrder, type LayoutContext, settle } from './harness/scenario.js';

/**
 * The Scheduled Tasks list and the countries table of a Zone must not move
 * while they load: skeleton rows first, then the rows in the same place. See
 * ../README.md#layout-stability.
 */

/**
 * The web font swaps at document start (OSS-1720, https://linear.app/vendure/issue/OSS-1720),
 * while the page skeleton shows. The "Rows per page" label of the table footer changes
 * width, and the page size select and the pager beside it move sideways with it. CI
 * measured 7.4px. Only that group, only at document start, only sideways by at most 12px.
 */
const PAGINATION_FONT_SWAP: AllowRule[] = [
    {
        node: /\[data-slot="table-pagination"\] > div/,
        label: /document start/,
        move: ([x, y, width, height], [x2, y2, width2, height2]) =>
            Math.round(y) === Math.round(y2) &&
            Math.round(height) === Math.round(height2) &&
            Math.abs(x2 - x) <= 12 &&
            Math.abs(width2 - width) <= 12,
    },
];

async function openScheduledTasks(ctx: LayoutContext) {
    await ctx.page.goto('/scheduled-tasks');
    await waitForList(ctx.page);
    await settle(ctx);
}

/** Opens the first Zone of the Zones list, which has countries in the e2e data. */
async function openFirstZone(ctx: LayoutContext) {
    await ctx.page.goto('/zones');
    await waitForList(ctx.page);
    await ctx.page.locator(`${TABLE} [data-slot="data-table-row-link"]`).first().click();
    await ctx.page.waitForURL(/\/zones\/[^/]+$/);
    await waitForList(ctx.page);
    await settle(ctx);
    // Load the page once more before the measured reload. Right after the click
    // that opened it, the table has only just stored its row count, and a reload
    // a few frames later can miss it (1 in about 4 first runs) and draw 10
    // skeleton rows. A user does not reload within frames of opening a page.
    await ctx.page.reload();
    await waitForList(ctx.page);
    await settle(ctx);
}

/**
 * Hands over every held operation but ZoneDetail until the router draws the
 * page skeleton. The router draws it only when the route loader takes longer
 * than its pending time, which a fast machine rarely does in the harness.
 */
async function holdZoneUntilPageSkeleton(ctx: LayoutContext) {
    const skeleton = ctx.page.locator('[data-skeleton="detail"]');
    for (let round = 0; round < 50; round++) {
        if ((await skeleton.count()) > 0) {
            // The router keeps the skeleton up for a minimum time (`defaultPendingMinMs`
            // in src/app/main.tsx). A release within it draws the page by a timer the
            // harness does not wait for, and the run would end on the skeleton. Measured:
            // a release 300ms after the skeleton drew the page 250ms later, one after 1s
            // drew it at once.
            await ctx.page.waitForTimeout(1_000);
            return;
        }
        const next = ctx.network.pending().find(op => op.name !== 'ZoneDetail');
        if (next) {
            await next.release();
            await settle(ctx);
        } else {
            await skeleton.waitFor({ state: 'attached', timeout: 1_000 }).catch(() => undefined);
        }
    }
    throw new Error(`No page skeleton while ZoneDetail is held. Held: ${ctx.network.describeHeld()}`);
}

test.describe('Scheduled Tasks and Zone countries layout at 1440', () => {
    test.use({ viewport: { width: 1440, height: 900 } });
    test.describe.configure({ timeout: 300_000 });

    test('Scheduled Tasks, cold reload', async ({ layout }) => {
        await forEachOrder(layout, {
            name: 'cold reload (scheduled tasks)',
            prepare: async ctx => {
                if (!new URL(ctx.page.url()).pathname.endsWith('/scheduled-tasks'))
                    await openScheduledTasks(ctx);
            },
            trigger: ({ page }) => page.reload({ waitUntil: 'commit' }),
        });
    });

    test.describe('Zone countries', () => {
        // The countries table only: the frame of the detail page around it
        // (content height) is the detail page skeleton's to keep still. The card and the
        // header cells by position, because the page skeleton's header cells have no text
        // and the `header` anchor names a cell by its text.
        // A function: Playwright reads an array here as a [value, options] pair.
        test.use({
            anchors: async ({}, use) =>
                use([
                    ...LIST_PAGE_ANCHORS.filter(a => a.key !== 'content'),
                    {
                        key: 'card',
                        display: 'countries card',
                        selector: TABLE,
                        props: ['x', 'y', 'width', 'height'],
                    },
                    {
                        key: 'column',
                        display: 'header cell',
                        selector: `${TABLE} thead th`,
                        props: ['x', 'y', 'width', 'height'],
                        each: 'index',
                    },
                ]),
        });

        // OSS-1717 (https://linear.app/vendure/issue/OSS-1717): the page skeleton drew a 10-row,
        // 5-column table, then the zone's table drew its one row (432px shorter). The page
        // skeleton now draws the zone's table as it will be.
        test('Zone countries, cold reload', async ({ layout }) => {
            const runs = await forEachOrder(layout, {
                name: 'cold reload (zone countries)',
                prepare: async ctx => {
                    if (!/\/zones\/[^/]+$/.test(new URL(ctx.page.url()).pathname)) await openFirstZone(ctx);
                },
                trigger: async ctx => {
                    await ctx.page.reload({ waitUntil: 'commit' });
                    await holdZoneUntilPageSkeleton(ctx);
                },
                allow: [...BREADCRUMB_FONT_SWAP, ...PAGINATION_FONT_SWAP],
            });
            // The zone's table requests its countries once it is drawn. Without this, a run
            // that ended on the page skeleton would pass.
            for (const run of runs) expect(run.released).toContain('ZoneMembers');
        });
    });
});
