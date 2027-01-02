import { LoginPage } from '../page-objects/login-page.js';
import { E2E_ADMIN_PASSWORD, ScopeFixtures } from '../utils/scope-fixtures.js';

import { type AllowRule, BREADCRUMB_FONT_SWAP } from './harness/analyze.js';
import { SHELL_ANCHORS } from './harness/anchors.js';
import { expect, test } from './harness/fixtures.js';
import type { AnchorSpec } from './harness/recorder.js';
import { forEachOrder, type LayoutContext, settle } from './harness/scenario.js';
import { fakeStoreSummaries } from './harness/store-summaries.js';

/**
 * A reload draws the app shell from the first paint (the boot screen in
 * index.html), and the app replaces it without a shift: the sidebar and the
 * top bar stay where the boot screen drew them, with and without "Working as". Each anchor
 * matches the boot screen's element first and the app's once the boot screen
 * is gone. See ../README.md#layout-stability.
 */

/**
 * The CommandDialog of @vendure-io/ui renders its sr-only DialogHeader outside
 * DialogContent, in the page flow. Its `sticky` class beats `sr-only`, so it
 * takes 1px of the shell row and the app is 1px narrower than the boot screen.
 * Remove this rule once the design system fixes it.
 */
const COMMAND_DIALOG_HEADER: AllowRule[] = [{ anchor: /^topbar$/, props: ['width'] }];

/** "Working as", which only an administrator of several Stores or Sellers has. */
const SWITCHER_ANCHOR: AnchorSpec = {
    key: 'switcher',
    display: 'Working as',
    selector: '.boot-switcher, [data-slot="sidebar-header"]',
    props: ['x', 'y', 'width', 'height'],
};

const PAGES = [
    { name: 'Insights', path: '/' },
    { name: 'Product list', path: '/products' },
    { name: 'Global settings', path: '/global-settings' },
];

function coldReload(layout: LayoutContext, name: string, path: string) {
    return forEachOrder(layout, {
        name: `cold reload (${name})`,
        prepare: async (ctx: LayoutContext) => {
            if (new URL(ctx.page.url()).pathname !== path) {
                await ctx.page.goto(path);
                await ctx.page.getByTestId('page-heading').waitFor();
                await settle(ctx);
            }
        },
        trigger: async ({ page }) => {
            await page.reload({ waitUntil: 'commit' });
        },
        allow: [...COMMAND_DIALOG_HEADER, ...BREADCRUMB_FONT_SWAP],
    });
}

test.describe('App shell on reload at 1440', () => {
    test.use({
        viewport: { width: 1440, height: 900 },
        // A function: Playwright reads an array here as a [value, options] pair.
        anchors: async ({}, use) => use(SHELL_ANCHORS),
    });
    test.describe.configure({ timeout: 300_000 });

    for (const { name, path } of PAGES) {
        test(`${name}, cold reload`, async ({ layout }) => {
            layout.network.fake('HomeStoreSummaries', fakeStoreSummaries);
            await coldReload(layout, name, path);
        });
    }

    test.describe('of an administrator of several Stores', () => {
        test.use({
            storageState: { cookies: [], origins: [] },
            anchors: async ({}, use) => use([...SHELL_ANCHORS, SWITCHER_ANCHOR]),
        });

        let fixtures: ScopeFixtures;
        const name = `layout-shell-${Date.now()}`;

        test.beforeAll(async ({ browser }) => {
            fixtures = await ScopeFixtures.open(browser);
            const storeIds = [
                await fixtures.createStore(`${name}-a`),
                await fixtures.createStore(`${name}-b`),
            ];
            const roleId = await fixtures.createRole({
                code: `${name}-role`,
                description: name,
                permissions: ['ReadCatalog'],
            });
            await fixtures.createAdministrator(
                name,
                storeIds.map(storeId => ({ roleId, scope: { kind: 'STORE', storeId } })),
            );
        });

        test.afterAll(async () => {
            await fixtures?.cleanUp();
        });

        test('Product list, cold reload', async ({ layout }) => {
            const loginPage = new LoginPage(layout.page);
            await loginPage.goto();
            await loginPage.login(`${name}@test.com`, E2E_ADMIN_PASSWORD);
            await expect(layout.page.getByRole('button', { name: /^Working as/ })).toBeVisible();

            await coldReload(layout, 'Product list', '/products');
        });
    });
});
