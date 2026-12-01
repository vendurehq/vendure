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
