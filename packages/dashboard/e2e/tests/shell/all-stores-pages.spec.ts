import { expect, type Page, test } from '@playwright/test';

import { DEFAULT_STORE_ID } from '../../constants.js';
import { withOwnSession } from '../../utils/own-session.js';
import { startInAllStores } from '../../utils/scope-fixtures.js';
import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

// In All Stores with several Stores, a request has no Store, Market or currency. Every page works in
// that scope or asks for a Store. None fails with an error page, an error toast or an Admin API error.
//
// The pages which need a Store are covered in depth by the specs of their area. This spec opens the
// list page of each section of the navigation, and the page of each new record that opens without a
// choice, to catch the page which still fails.
//
// Not in this spec: Home, because the e2e server has no dashboard metrics (insights.spec.ts covers it
// with mocks), and the dialog of a new draft order (orders.spec.ts).
const LIST_PAGES = [
    '/products',
    '/product-variants',
    '/collections',
    '/facets',
    '/option-groups',
    '/assets',
    '/listings',
    '/price-lists',
    '/orders',
    '/customers',
    '/customer-groups',
    '/customer-pools',
    '/promotions',
    '/stores',
    '/markets',
    '/sales-channels',
    '/sellers',
    '/stock-locations',
    '/shipping-methods',
    '/payment-methods',
    '/tax-categories',
    '/tax-rates',
    '/countries',
    '/zones',
    '/global-settings',
    '/administrators',
    '/roles',
    '/api-keys',
    '/job-queue',
    '/scheduled-tasks',
    '/settings-store',
    '/profile',
];

/** The lists whose "new" page can be opened without choosing anything first. */
const NEW_PAGES = [
    '/products/new',
    '/collections/new',
    '/facets/new',
    '/option-groups/new',
    '/price-lists/new',
    '/customers/new',
    '/customer-groups/new',
    '/customer-pools/new',
    '/promotions/new',
    '/stores/new',
    '/markets/new',
    '/sales-channels/new',
    '/sellers/new',
    '/stock-locations/new',
    '/shipping-methods/new',
    '/payment-methods/new',
    '/tax-categories/new',
    '/tax-rates/new',
    '/countries/new',
    '/zones/new',
    '/administrators/new',
    '/roles/new',
    '/api-keys/new',
];

/**
 * Queries which fail in the e2e server whatever the scope is. It does not register the user settings
 * of the Dashboard, and it has no dashboard metrics. The sign-in lands on Home, whose widgets ask for
 * them, so a request of Home can still be in flight when a page opens.
 */
const NO_STORE_MATTER = new Set(['GetSettingsStoreValue', 'GetOrderChartData', 'GetOrderSummaryComparison']);

/**
 * Collects what a page does wrong while it loads: Admin API errors, and error toasts, which
 * disappear after a few seconds and so are recorded as they show. Call `settled()` before you read
 * `failures`.
 */
async function watchForFailures(page: Page) {
    const failures: string[] = [];
    const pending: Array<Promise<void>> = [];
    page.on('response', response => {
        if (!response.url().includes('admin-api') || response.request().method() !== 'POST') {
            return;
        }
        pending.push(
            (async () => {
                try {
                    const body = await response.json();
                    const operation = (response.request().postData() ?? '').match(
                        /(?:query|mutation)\s+(\w+)/,
                    )?.[1];
                    for (const error of body?.errors ?? []) {
                        if (operation && NO_STORE_MATTER.has(operation)) {
                            continue;
                        }
                        failures.push(`${operation ?? 'request'}: ${error.message}`);
                    }
                } catch {
                    // The response has no JSON body, or the page has closed
                }
            })(),
        );
    });
    await page.addInitScript(() => {
        const seen = new Set<string>();
        (window as any).__errorToasts = [] as string[];
        new MutationObserver(() => {
            for (const toast of document.querySelectorAll('[data-sonner-toast][data-type="error"]')) {
                const text = toast.textContent ?? '';
                if (!seen.has(text)) {
                    seen.add(text);
                    (window as any).__errorToasts.push(text);
                }
            }
        }).observe(document, { childList: true, subtree: true });
    });
    return {
        failures,
        async settled() {
            await Promise.all(pending);
            const toasts: string[] = await page.evaluate(() => (window as any).__errorToasts ?? []);
            // The setup checklist reports the findings of the e2e Stores as a toast, which is no failure
            failures.push(...toasts.filter(text => !text.startsWith('Store setup')).map(t => `toast: ${t}`));
            return failures;
        },
    };
}

test.describe('Pages in All Stores with several Stores', () => {
    test.beforeAll(async ({ browser }) => {
        // second-store.setup.ts creates a second Store, but a run of this file alone must not depend on it
        const context = await browser.newContext();
        try {
            const client = new VendureAdminClient(await context.newPage());
            await client.login();
            const { stores } = await client.gql(`query { stores { totalItems } }`);
            expect(stores.totalItems).toBeGreaterThanOrEqual(2);
        } finally {
            await context.close();
        }
    });

    for (const path of [...LIST_PAGES, ...NEW_PAGES]) {
        test(`${path} works or asks for a Store`, async ({ browser }) => {
            await withOwnSession(browser, async page => {
                await startInAllStores(page);
                const watcher = await watchForFailures(page);
                await page.goto(path);
                await expect(page.getByTestId('scope-switcher')).toContainText('All Stores');
                await expect(page.locator('#boot-splash')).toHaveCount(0);
                // Let the requests of the page settle
                await page.waitForLoadState('networkidle');
                await expect(page.getByText("We couldn't load this page")).toHaveCount(0);
                await expect(page.getByText('Access denied')).toHaveCount(0);
                expect(await watcher.settled()).toEqual([]);
            });
        });
    }

    test('the product list requests no Store in All Stores', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            const storeHeaders: Array<string | undefined> = [];
            page.on('request', request => {
                if (
                    request.url().includes('admin-api') &&
                    (request.postData() ?? '').includes('query ProductList(')
                ) {
                    storeHeaders.push(request.headers()['vendure-store']);
                }
            });
            await page.goto('/products');
            await expect(page.getByTestId('scope-switcher')).toContainText('All Stores');
            await page.waitForLoadState('networkidle');
            expect(storeHeaders.length).toBeGreaterThan(0);
            // The request asks without a Store, and does not fall back to the default Store
            expect(storeHeaders).not.toContain(DEFAULT_STORE_ID);
            expect(storeHeaders.every(header => !header)).toBe(true);
        });
    });
});
