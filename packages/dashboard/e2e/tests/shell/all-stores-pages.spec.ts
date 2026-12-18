import { expect, type Page, test } from '@playwright/test';

import { DEFAULT_STORE_ID } from '../../constants.js';
import { withOwnSession } from '../../utils/own-session.js';
import { startInAllStores } from '../../utils/scope-fixtures.js';
import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

// OSS-1906 — in All Stores with several Stores, a request has no Store, Market or currency. Every page
// works in that scope or asks for a Store. None fails with an error page, an error toast or an
// Admin API error.
//
// The pages which need a Store are covered in depth by the specs of their area. This spec opens each
// page of the navigation, and the page of each new record, to catch the page which still fails.

// Home is not in the list: the e2e server has no dashboard metrics, so insights.spec.ts covers it with mocks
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
];

/** Collects what a page does wrong while it loads. */
function watchForFailures(page: Page) {
    const failures: string[] = [];
    page.on('response', async response => {
        if (!response.url().includes('admin-api') || response.request().method() !== 'POST') {
            return;
        }
        try {
            const body = await response.json();
            const operation = (response.request().postData() ?? '').match(/(?:query|mutation)\s+(\w+)/)?.[1];
            for (const error of body?.errors ?? []) {
                // The e2e server does not register the user settings of the Dashboard. This is no Store matter
                if (operation === 'GetSettingsStoreValue') {
                    continue;
                }
                failures.push(`${operation ?? 'request'}: ${error.message}`);
            }
        } catch {
            // The response has no JSON body, or the page has closed
        }
    });
    return failures;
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
                const failures = watchForFailures(page);
                await page.goto(path);
                await expect(page.getByTestId('scope-switcher')).toContainText('All Stores');
                // The page has rendered its title
                await expect(page.locator('main h1, [data-slot="page-title"]').first()).toBeVisible({
                    timeout: 20_000,
                });
                // Let the requests of the page settle
                await page.waitForLoadState('networkidle');
                await expect(page.getByText("We couldn't load this page")).toHaveCount(0);
                await expect(page.getByText('Access denied')).toHaveCount(0);
                // The setup checklist reports the findings of the e2e Stores as a toast, which is no failure
                await expect(
                    page
                        .locator('[data-sonner-toast][data-type="error"]')
                        .filter({ hasNotText: 'Store setup' }),
                ).toHaveCount(0);
                expect(failures).toEqual([]);
            });
        });
    }

    test('lists no Store to fall back on: the default Store is not assumed', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            const storeHeaders = new Set<string | undefined>();
            page.on('request', request => {
                if (request.url().includes('admin-api')) {
                    storeHeaders.add(request.headers()['vendure-store']);
                }
            });
            await page.goto('/products');
            await expect(page.getByTestId('scope-switcher')).toContainText('All Stores');
            await page.waitForLoadState('networkidle');
            // The product list asks without a Store, not in the default one
            expect(storeHeaders.has(undefined) || storeHeaders.has('')).toBe(true);
            expect(storeHeaders.has(DEFAULT_STORE_ID)).toBe(false);
        });
    });
});
