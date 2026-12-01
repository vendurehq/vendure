import type { AllowRule } from './analyze.js';
import type { LayoutContext } from './scenario.js';
import { settle } from './scenario.js';

/**
 * Hands over every held operation but `operationName`, the query of the page's
 * route loader, until the router draws the page skeleton. The router draws it
 * only when the route loader takes longer than its pending time, which a fast
 * machine rarely does in the harness, and a slow CI runner often does.
 */
export async function holdUntilPageSkeleton(ctx: LayoutContext, operationName: string) {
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
        const next = ctx.network.pending().find(op => op.name !== operationName);
        if (next) {
            await next.release();
            await settle(ctx);
        } else {
            await skeleton.waitFor({ state: 'attached', timeout: 1_000 }).catch(() => undefined);
        }
    }
    throw new Error(`No page skeleton while ${operationName} is held. Held: ${ctx.network.describeHeld()}`);
}

/**
 * The web font swaps at document start (OSS-1720, https://linear.app/vendure/issue/OSS-1720),
 * while the page skeleton shows. The "Rows per page" label of the table footer changes
 * width, and the page size select and the pager beside it move sideways with it. CI
 * measured 7.4px. Only that group, only at document start, only sideways by at most 12px.
 */
export const PAGINATION_FONT_SWAP: AllowRule[] = [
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
