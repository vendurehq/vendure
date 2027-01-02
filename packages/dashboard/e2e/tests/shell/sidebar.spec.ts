import { expect, type Page, test } from '@playwright/test';

import { LS_KEY_ACTIVE_SCOPE, LS_KEY_USER_SETTINGS } from '../../../src/lib/storage-keys.js';
import { DEFAULT_STORE_ID } from '../../constants.js';
import { withOwnSession } from '../../utils/own-session.js';
import {
    E2E_ADMIN_PASSWORD,
    ScopeFixtures,
    showOnlyDefaultStore,
    startInStore,
} from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import { openWorkingAs, workAs, workingAs } from '../../utils/working-as.js';

test.describe('Dashboard shell sidebar', () => {
    test('shows the platform sidebar-toggle shortcut', async ({ page }) => {
        await page.goto('/');
        const trigger = page.locator('[data-sidebar="trigger"]').first();
        await trigger.hover();
        await expect(page.getByText(/Toggle sidebar/)).toBeVisible();
        await expect(page.getByText(/(⌘B|Ctrl\+B)/)).toBeVisible();
    });

    test('navigates with keytips and restores a collapsed sidebar', async ({ page }) => {
        await page.goto('/');
        const sidebar = page.locator('[data-slot="sidebar"]');
        await page.locator('[data-sidebar="trigger"]').first().click();
        await expect(sidebar).toHaveAttribute('data-state', 'collapsed');

        await page.keyboard.down('g');
        await expect(sidebar).toHaveAttribute('data-state', 'expanded');
        await expect(sidebar.getByText('P', { exact: true })).toBeVisible();
        await page.keyboard.up('g');
        await expect(sidebar).toHaveAttribute('data-state', 'collapsed');

        await page.keyboard.down('g');
        await expect(sidebar).toHaveAttribute('data-state', 'expanded');
        await page.waitForTimeout(1_750);
        await expect(sidebar).toHaveAttribute('data-state', 'expanded');
        await page.keyboard.up('g');
        await expect(sidebar).toHaveAttribute('data-state', 'collapsed');

        await page.keyboard.down('g');
        await page.keyboard.press('p');
        await page.keyboard.up('g');
        await expect(page).toHaveURL(/\/products(?:\?.*)?$/);
        await expect(sidebar).toHaveAttribute('data-state', 'collapsed');
    });

    test('shows the main level for keytips on a Settings page and returns to Settings afterwards', async ({
        page,
    }) => {
        await page.goto('/global-settings');
        const sidebar = page.locator('[data-slot="sidebar"]');
        const globalSettings = sidebar.getByText('Global Settings', { exact: true });
        await expect(globalSettings).toBeVisible();

        await page.keyboard.down('g');
        await expect(globalSettings).toBeHidden();
        await expect(sidebar.getByText('P', { exact: true })).toBeVisible();
        await expect(sidebar.getByText('S', { exact: true })).toBeVisible();

        await page.keyboard.up('g');
        await expect(globalSettings).toBeVisible();

        // G S opens Settings at its first page
        await page.goto('/');
        await expect(sidebar.getByText('Home', { exact: true })).toBeVisible();
        await page.keyboard.down('g');
        await expect(sidebar.getByText('P', { exact: true })).toBeVisible();
        await page.keyboard.press('s');
        await page.keyboard.up('g');
        await expect(page).toHaveURL(/\/stores(?:\?.*)?$/);
    });

    test('slides into Settings and back to the page it came from', async ({ page }) => {
        await page.goto('/orders');
        const sidebar = page.locator('[data-slot="sidebar"]');
        await sidebar.getByRole('link', { name: 'Settings', exact: true }).click();
        await expect(page).toHaveURL(/\/stores(?:\?.*)?$/);
        const back = sidebar.getByRole('link', { name: 'Settings, back' });
        await expect(back).toBeVisible();
        await expect(sidebar.getByText('Orders', { exact: true })).toBeHidden();

        // Another Settings page and its detail page keep the Settings level
        await sidebar.getByRole('link', { name: 'Tax Rates', exact: true }).click();
        await expect(page).toHaveURL(/\/tax-rates(?:\?.*)?$/);
        await expect(back).toBeVisible();
        await page.getByRole('table').getByRole('link').first().click();
        await expect(page).toHaveURL(/\/tax-rates\/[^/?]+(?:\?.*)?$/);
        await expect(back).toBeVisible();

        // Back to the list it came from, not to a path under the current Settings page
        await back.click();
        await expect(page).toHaveURL(url => /^(\/dashboard)?\/orders$/.test(url.pathname));
        await expect(sidebar.getByRole('link', { name: 'Orders', exact: true })).toBeVisible();
    });

    test('does not trigger navigation while typing', async ({ page }) => {
        await page.goto('/profile');
        const firstName = page
            .locator('[data-slot="field"]')
            .filter({ hasText: 'First name' })
            .getByRole('textbox');
        await firstName.focus();
        await page.keyboard.type('gp');
        await expect(page).toHaveURL(/\/profile$/);
    });

    // An extension supplies live results to the command palette
    test('searches a source of an extension in the command palette', async ({ page }) => {
        const records = [
            { id: '1', type: 'product', title: 'Laptop', description: 'L2201308', url: '/products/1' },
            {
                id: '2',
                type: 'customer',
                title: 'Hayden Zieme',
                description: 'Customer',
                url: '/customers/1',
            },
        ];
        let release = () => {};
        const held = new Promise<void>(resolve => (release = resolve));
        let failing = false;
        await page.route('**/e2e-command-palette?*', async route => {
            const filter = new URL(route.request().url()).searchParams.get('filter');
            await held;
            await (failing
                ? route.fulfill({ status: 500 })
                : route.fulfill({ json: records.filter(({ type }) => !filter || type === filter) }));
        });
        const palette = page.getByRole('dialog', { name: 'Search the Dashboard' });
        const option = (name: string) => palette.getByRole('option', { name });
        const field = palette.getByRole('combobox', { name: 'Search' });

        await page.goto('/');
        await expect(page.locator('[data-slot="sidebar"]')).toBeVisible();
        await page.keyboard.press('ControlOrMeta+k');
        await field.fill('tax');

        // The pages do not wait for the source
        await expect(option('Tax Rates')).toBeVisible();
        await expect(palette.locator('[data-slot="loading-state"]')).toHaveCSS('opacity', '1');
        await saveScreenshot(page, 'command-palette-loading', { fullPage: false });
        const selected = palette.locator('[role="option"][aria-selected="true"]');
        const first = await selected.textContent();

        release();
        await expect(option('Laptop')).toBeVisible();
        await expect(option('Hayden Zieme')).toBeVisible();
        await expect(selected).toHaveText(first ?? '');
        await saveScreenshot(page, 'command-palette-results', { fullPage: false });

        await palette.getByRole('radio', { name: 'Customers' }).click();
        await expect(option('Laptop')).toBeHidden();
        await expect(option('Tax Rates')).toBeHidden();
        await expect(option('Hayden Zieme')).toHaveAttribute('aria-selected', 'true');
        await expect(field).toBeFocused();
        await saveScreenshot(page, 'command-palette-filter', { fullPage: false });
        await palette.getByRole('radio', { name: 'All' }).click();

        failing = true;
        await field.fill('stock');
        const retry = option('Could not load search results');
        await expect(retry).toBeVisible();
        await expect(option('Stock Locations')).toBeVisible();
        await saveScreenshot(page, 'command-palette-error', { fullPage: false });

        failing = false;
        await retry.click();
        await option('Laptop').click();
        await expect(page).toHaveURL(/\/products\/1$/);
        await expect(palette).toBeHidden();
    });

    // An extension lists recent items above the pages. The unit tests cover the order and the wait.
    test('opens the command palette with recent items on top, at its final height', async ({ page }) => {
        await page.addInitScript(() => {
            const recent = [
                { id: '1', type: 'product', title: 'Laptop', description: 'L2201308', url: '/products/1' },
                {
                    id: '2',
                    type: 'customer',
                    title: 'Hayden Zieme',
                    description: 'Customer',
                    url: '/customers/1',
                },
            ];
            localStorage.setItem('e2e-command-palette-recent', JSON.stringify(recent));
        });
        await page.goto('/');
        await expect(page.locator('[data-slot="sidebar"]')).toBeVisible();

        // Records the height of the dialog in each frame, from the first one that shows it
        const heights = await page.evaluateHandle(() => {
            const seen = new Set<number>();
            const sample = () => {
                const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
                if (dialog) {
                    seen.add(dialog.offsetHeight);
                }
                requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
            return seen;
        });
        await page.keyboard.press('ControlOrMeta+k');

        const options = page.getByRole('dialog', { name: 'Search the Dashboard' }).getByRole('option');
        await expect(options.nth(0)).toContainText('Laptop');
        await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');
        await expect(options.nth(1)).toContainText('Hayden Zieme');
        await expect(options.nth(2)).toContainText('Home');
        // One more frame, so that the list with its rows is in the record too
        const seen = await heights.evaluate(
            set =>
                new Promise<number[]>(resolve =>
                    requestAnimationFrame(() => requestAnimationFrame(() => resolve([...set]))),
                ),
        );
        expect(seen).toHaveLength(1);
        await saveScreenshot(page, 'command-palette-recent', { fullPage: false });
    });
});

test.describe('Keyboard shortcuts', () => {
    const palette = (page: Page) => page.getByRole('dialog', { name: 'Search the Dashboard' });
    const help = (page: Page) => page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    const sidebar = (page: Page) => page.locator('[data-slot="sidebar"]');
    const openHome = async (page: Page) => {
        await page.goto('/');
        await expect(sidebar(page).getByText('Home', { exact: true })).toBeVisible();
    };
    const pressWhileHoldingG = async (page: Page, letter: string) => {
        await page.keyboard.down('g');
        await page.keyboard.press(letter);
        await page.keyboard.up('g');
    };

    test('lists built-in and extension commands once, with the shortcuts that work', async ({ page }) => {
        await openHome(page);
        await page.keyboard.press('ControlOrMeta+k');
        const option = (name: string) => palette(page).getByRole('option', { name });
        await expect(option('Orders')).toHaveCount(1);
        await expect(option('Orders')).toContainText('G O');
        await expect(option('E2E extension page')).toHaveCount(1);
        await expect(option('E2E extension page')).toContainText('G X');
        await expect(option('E2E extension action')).toHaveCount(1);
        await expect(option('E2E extension action')).not.toContainText('G ');

        await option('E2E extension action').click();
        await expect(page).toHaveURL(/\/e2e-extension-page$/);
        await openHome(page);
        await pressWhileHoldingG(page, 'x');
        await expect(page).toHaveURL(/\/e2e-extension-page$/);
    });

    test('takes only ⌘K on an Apple platform', async ({ page }) => {
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
            Object.defineProperty(navigator, 'userAgentData', { get: () => undefined });
        });
        await openHome(page);
        await page.keyboard.press('Control+k');
        // Two frames, so that a palette which Ctrl+K opened is drawn
        await page.evaluate(
            () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        await expect(palette(page)).toBeHidden();
        await page.keyboard.press('Meta+k');
        await expect(palette(page)).toBeVisible();
        await page.keyboard.press('Meta+k');
        await expect(palette(page)).toBeHidden();
    });

    for (const [platform, mod] of [
        ['MacIntel', 'Meta'],
        ['Linux x86_64', 'Control'],
    ]) {
        test(`names the ${mod} key on the search field and on its icon button`, async ({ page }) => {
            await page.addInitScript(value => {
                Object.defineProperty(navigator, 'platform', { get: () => value });
                Object.defineProperty(navigator, 'userAgentData', { get: () => undefined });
            }, platform);
            await openHome(page);
            const search = sidebar(page).locator('[aria-keyshortcuts]');
            const field = sidebar(page).locator('[data-slot="search-trigger"]');
            await expect(field).toBeVisible();
            await expect(search).toHaveCount(1);
            await expect(search).toHaveAttribute('aria-keyshortcuts', `${mod}+K`);
            await page.keyboard.press(`${mod}+b`);
            await expect(field).toHaveCount(0);
            await expect(search).toHaveCount(1);
            await expect(search).toHaveAttribute('aria-keyshortcuts', `${mod}+K`);
        });
    }

    test('keeps the keys in an editor and in an open dialog', async ({ page }) => {
        await page.goto('/products/1');
        const editor = page.getByTestId('rich-text-editor').first().locator('.ProseMirror');
        await editor.click();
        await page.keyboard.press('ControlOrMeta+End');
        await page.keyboard.type('gp?');
        await expect(editor).toContainText('gp?');
        await expect(help(page)).toBeHidden();

        await page.keyboard.press('ControlOrMeta+k');
        await expect(palette(page)).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(palette(page)).toBeHidden();
        await expect(editor).toBeFocused();

        // A dialog that a palette entry opens returns the focus to the same place
        await page.keyboard.press('ControlOrMeta+k');
        await palette(page).getByRole('option', { name: 'Keyboard shortcuts' }).click();
        await expect(help(page)).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(help(page)).toBeHidden();
        await expect(editor).toBeFocused();
        await expect(editor).toContainText('gp?');
        await expect(page).toHaveURL(/\/products\/1$/);

        // The editor text is not saved, so the page may ask before it is left
        page.on('dialog', dialog => void dialog.accept());
        await openHome(page);
        await page.keyboard.press('?');
        await expect(help(page)).toBeVisible();
        await page.keyboard.press('ControlOrMeta+k');
        await pressWhileHoldingG(page, 'p');
        await expect(palette(page)).toBeHidden();
        await expect(help(page)).toBeVisible();
        await expect(page).toHaveURL(/\/$/);
    });

    test('leaves Mod+K and Escape to the input method while it composes text', async ({ page }) => {
        await openHome(page);
        await page.keyboard.press('ControlOrMeta+k');
        const search = palette(page).getByRole('combobox', { name: 'Search' });
        await expect(search).toBeFocused();
        // Keys count as part of a composition only while the browser itself holds one
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
        // Escape comes last: after a wrong close, Mod+K would open the palette again
        await page.keyboard.press('ControlOrMeta+k');
        await page.keyboard.press('Escape');
        // Two frames, so that a palette which closed is drawn as closed
        await page.evaluate(
            () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        await expect(search).toBeFocused();
        await cdp.send('Input.insertText', { text: 'に' });
        await page.keyboard.press('Escape');
        await expect(palette(page)).toBeHidden();
    });

    test('cancels held G when the palette opens', async ({ page }) => {
        await openHome(page);
        await page.keyboard.down('g');
        await expect(sidebar(page).getByText('P', { exact: true })).toBeVisible();
        await page.keyboard.press('ControlOrMeta+k');
        await expect(palette(page)).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(palette(page)).toBeHidden();
        await page.keyboard.press('p');
        await page.keyboard.up('g');
        await expect(sidebar(page).getByText('P', { exact: true })).toBeHidden();
        await expect(page).toHaveURL(/\/$/);
    });

    test('turns single-key shortcuts off, also after a reload', async ({ browser }) => {
        // The setting is saved for the administrator, so this needs one of its own
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const email = await fixtures.createAdministratorWithRole(
                `e2e-shortcuts-${Date.now()}`,
                ['ReadCatalog'],
                { kind: 'GLOBAL' },
            );
            const { page, close } = await fixtures.signIn(browser, email);
            await expect(sidebar(page)).toBeVisible();

            await page.keyboard.press('?');
            await expect(help(page)).toContainText('Products');
            await expect(help(page)).toContainText('Hold G, then press P');
            // No permission to read orders
            await expect(help(page)).not.toContainText('Orders');
            await saveScreenshot(page, 'keyboard-shortcuts', { fullPage: false });

            await help(page).getByRole('switch', { name: 'Single-key shortcuts' }).click();
            await expect(help(page)).not.toContainText('Hold G');
            await expect(help(page)).toContainText('are off');
            await saveScreenshot(page, 'keyboard-shortcuts-off', { fullPage: false });
            await page.keyboard.press('Escape');
            await expect(help(page)).toBeHidden();

            await page.reload();
            await expect(sidebar(page).getByText('Products', { exact: true }).first()).toBeVisible();
            const url = page.url();
            await pressWhileHoldingG(page, 'p');
            await page.keyboard.press('?');
            await page.keyboard.press('ControlOrMeta+k');
            await expect(palette(page)).toBeVisible();
            await expect(help(page)).toBeHidden();
            expect(page.url()).toBe(url);
            const products = palette(page).getByRole('option', { name: 'Products', exact: true });
            await expect(products).toBeVisible();
            await expect(products).not.toContainText('G P');

            // The help stays available from the palette and the user menu, to turn them on again
            await palette(page).getByRole('combobox', { name: 'Search' }).fill('keyboard');
            await page.keyboard.press('Enter');
            await expect(help(page)).toBeVisible();
            await expect(palette(page)).toBeHidden();
            await page.keyboard.press('Escape');
            await expect(help(page)).toBeHidden();
            await sidebar(page).getByRole('button', { name: /E2E/ }).click();
            await page.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
            await help(page).getByRole('switch', { name: 'Single-key shortcuts' }).click();
            await page.keyboard.press('Escape');
            await expect(help(page)).toBeHidden();
            await pressWhileHoldingG(page, 'p');
            await expect(page).toHaveURL(/\/products(?:\?.*)?$/);
            await close();
        } finally {
            await fixtures.cleanUp();
        }
    });
});

// "Working as": where an administrator works who has roles in several Stores or for several Sellers, or
// who may do more in a Store than their global role allows
test.describe('Working as', () => {
    test.describe.configure({ mode: 'serial' });

    const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
    const alphaCode = `e2e-a3-alpha-${suffix}`;
    const betaCode = `e2e-a3-beta-${suffix}`;
    const sellerName = `E2E A3 Seller ${suffix}`;
    const alphaProduct = `E2E A3 Alpha Mug ${suffix}`;
    const storeAdminName = `a3-store-admin-${suffix}`;
    const sellerAdminName = `a3-seller-admin-${suffix}`;
    const globalAdminName = `a3-global-admin-${suffix}`;
    const twoStoreAdminName = `a3-two-store-admin-${suffix}`;
    const mixedAdminName = `a3-mixed-admin-${suffix}`;
    const readerAdminName = `a3-reader-admin-${suffix}`;
    let fixtures: ScopeFixtures;
    let alphaId: string;
    let betaId: string;

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        alphaId = await fixtures.createStore(alphaCode);
        betaId = await fixtures.createStore(betaCode);
        const sellerId = await fixtures.createSeller(sellerName);
        await fixtures.createProduct(alphaProduct, { salesChannelToken: alphaCode });
        const sellerRole = await fixtures.createRole(
            {
                code: `a3-seller-${suffix}`,
                description: 'A3 Seller role',
                // Without ReadSeller, the menu shows the id of the Seller
                permissions: ['ReadCatalog', 'ReadSeller'],
            },
            { sellerId },
        );
        // Without ReadSettings or ReadSalesChannel, which reading Store.defaultSalesChannel needs
        const roleId = await fixtures.createRole({
            code: `a3-store-${suffix}`,
            description: 'A3 Store role',
            permissions: ['ReadCatalog', 'ReadStore'],
        });
        const alpha = { roleId, scope: { kind: 'STORE', storeId: alphaId } };
        const beta = { roleId, scope: { kind: 'STORE', storeId: betaId } };
        const seller = { roleId: sellerRole, scope: { kind: 'SELLER', sellerId } };
        await fixtures.createAdministrator(storeAdminName, [alpha]);
        await fixtures.createAdministrator(twoStoreAdminName, [alpha, beta]);
        await fixtures.createAdministrator(sellerAdminName, [seller]);
        await fixtures.createAdministrator(mixedAdminName, [alpha, beta, seller]);
        await fixtures.createAdministrator(globalAdminName, [{ roleId, scope: { kind: 'GLOBAL' } }]);
        const orderRoleId = await fixtures.createRole({
            code: `a3-orders-${suffix}`,
            description: 'A3 Orders role',
            permissions: ['ReadOrder', 'ReadStore'],
        });
        await fixtures.createAdministrator(readerAdminName, [
            { roleId, scope: { kind: 'GLOBAL' } },
            { roleId: orderRoleId, scope: { kind: 'STORE', storeId: alphaId } },
        ]);
    });

    test.afterAll(async () => {
        await fixtures?.cleanUp();
    });

    const asAdmin = (name: string) => ({ username: `${name}@test.com`, password: E2E_ADMIN_PASSWORD });

    const savedScopes = (page: Page) =>
        page.evaluate(
            ([scopeKey, settingsKey]) => ({
                active: JSON.parse(localStorage.getItem(scopeKey) ?? 'null'),
                inSettings: JSON.parse(localStorage.getItem(settingsKey) ?? '{}').activeScope,
            }),
            [LS_KEY_ACTIVE_SCOPE, LS_KEY_USER_SETTINGS],
        );

    test('keeps a global administrator in all Stores, also with a Store saved', async ({ browser }) => {
        await withOwnSession(
            browser,
            async page => {
                await startInStore(page, alphaId);
                await page.goto('/products');
                const allStores = { kind: 'GLOBAL' };
                await expect
                    .poll(() => savedScopes(page))
                    .toEqual({ active: allStores, inSettings: allStores });
                // A product of the default Store, which the Store saved doesn't sell
                await expect(page.locator('tbody tr').filter({ hasText: 'Laptop' }).first()).toBeVisible();
                await expect(workingAs(page)).toHaveCount(0);
                await saveScreenshot(page, 'sidebar-global-admin');
            },
            asAdmin(globalAdminName),
        );
    });

    test('lets an administrator into the Store where they may do more than in all Stores', async ({
        browser,
    }) => {
        await withOwnSession(
            browser,
            async page => {
                const orders = page
                    .locator('[data-slot="sidebar"]')
                    .getByRole('link', { name: 'Orders', exact: true });
                await page.goto('/products');
                await expect(workingAs(page)).toContainText('All Stores');
                await expect(orders).toHaveCount(0);

                await workAs(page, alphaCode);
                await orders.click();
                await expect(page.getByTestId('page-heading')).toContainText('Orders');

                await openWorkingAs(page);
                await page.getByRole('menuitem', { name: 'All Stores' }).click();
                await expect(workingAs(page)).toContainText('All Stores');
                await expect(orders).toHaveCount(0);
            },
            asAdmin(readerAdminName),
        );
    });

    test('offers their Stores and Sellers to an administrator of several, and searches them', async ({
        browser,
    }) => {
        await withOwnSession(
            browser,
            async page => {
                await page.goto('/products');
                await openWorkingAs(page);
                await expect(page.getByRole('menuitem', { name: alphaCode })).toBeVisible();
                await expect(page.getByRole('menuitem', { name: betaCode })).toBeVisible();
                await expect(page.getByRole('menuitem', { name: sellerName })).toBeVisible();
                await expect(page.getByRole('menuitem', { name: 'All Stores' })).toHaveCount(0);
                await saveScreenshot(page, 'sidebar-several-scopes-open');

                await page.getByRole('textbox', { name: 'Search Stores and Sellers' }).fill(betaCode);
                await expect(page.getByRole('menuitem', { name: alphaCode })).toHaveCount(0);
                await expect(page.getByRole('menuitem', { name: sellerName })).toHaveCount(0);
                await page.getByRole('menuitem', { name: betaCode }).click();
                await expect(page.getByRole('button', { name: `Working as ${betaCode}` })).toBeVisible();
                await expect(page.getByRole('menu')).toHaveCount(0);
                await saveScreenshot(page, 'sidebar-several-scopes');

                await workAs(page, sellerName);
            },
            asAdmin(mixedAdminName),
        );
    });

    test('lists the products of the Store the administrator works in', async ({ browser }) => {
        await withOwnSession(
            browser,
            async page => {
                await page.goto('/products');
                // Without a saved scope they work in their first Store
                await expect(workingAs(page)).toContainText(alphaCode);
                const product = page.locator('tbody').getByText(alphaProduct, { exact: true });
                await expect(product).toBeVisible();

                await workAs(page, betaCode);
                await expect(product).toHaveCount(0);

                await workAs(page, alphaCode);
                await expect(product).toBeVisible();
            },
            asAdmin(twoStoreAdminName),
        );
    });

    test('keeps the Store across a reload and sends it in the Store header', async ({ browser }) => {
        await withOwnSession(
            browser,
            async page => {
                const storeScope = { kind: 'STORE', storeId: betaId };
                // Switch in the UI: a scope written to localStorage while the app loads is
                // overwritten by the one the app has
                await page.goto('/');
                await workAs(page, betaCode);
                await expect
                    .poll(() => savedScopes(page))
                    .toEqual({ active: storeScope, inSettings: storeScope });

                // The switcher shows the Store's code only once the switch's ActiveScope response is
                // in, so the next ActiveScope request is the reload's
                const [request] = await Promise.all([
                    page.waitForRequest(r => !!r.postData()?.includes('query ActiveScope')),
                    page.reload(),
                ]);
                expect(request.headers()['vendure-store']).toBe(betaId);
                expect(request.headers()['vendure-token']).toBeUndefined();
                // The scope is still covered, so it is kept rather than replaced by the first Store
                await expect(workingAs(page)).toContainText(betaCode);
                await page.waitForLoadState('networkidle');
                expect(await savedScopes(page)).toEqual({ active: storeScope, inSettings: storeScope });
            },
            asAdmin(twoStoreAdminName),
        );
    });

    // The scope queries must not read fields which the admin of several Stores may not read, and
    // the list of their Stores is read in a Store they cover
    test('names and keeps the Store of an admin of several Stores, and lists their Stores', async ({
        browser,
    }) => {
        /** Runs the action and returns the body of the ActiveScope response it causes. */
        async function activeScopeResponse(page: Page, action: () => Promise<unknown>) {
            const [response] = await Promise.all([
                page.waitForResponse(r => !!r.request().postData()?.includes('query ActiveScope')),
                action(),
            ]);
            return response.json();
        }
        await withOwnSession(
            browser,
            async page => {
                const first = await activeScopeResponse(page, () => page.goto('/products'));
                expect(first.errors).toBeUndefined();
                expect(first.data.activeScope.store.code).toBe(alphaCode);
                await openWorkingAs(page);
                await expect(page.getByRole('menuitem', { name: betaCode })).toBeVisible();
                await page.keyboard.press('Escape');

                // A refused Store would make the provider move on to the next one
                const afterReload = await activeScopeResponse(page, () => page.reload());
                expect(afterReload.errors).toBeUndefined();
                await expect(workingAs(page)).toContainText(alphaCode);
            },
            asAdmin(twoStoreAdminName),
        );
    });

    for (const [scope, name] of [
        ['Store', storeAdminName],
        ['Seller', sellerAdminName],
    ]) {
        test(`shows no switcher to the administrator of one ${scope}`, async ({ browser }) => {
            await withOwnSession(
                browser,
                async page => {
                    await page.goto('/products');
                    await expect(page.getByTestId('page-heading')).toBeVisible();
                    await expect(workingAs(page)).toHaveCount(0);
                    await saveScreenshot(page, `sidebar-one-${scope.toLowerCase()}`);
                },
                asAdmin(name),
            );
        });
    }
});

test.describe('Pages in the sidebar', () => {
    const entry = (page: Page, name: string) =>
        page.locator('[data-slot="sidebar"]').getByRole('link', { name, exact: true });

    test('leaves out what a small shop does not use, and opens it from the command palette', async ({
        page,
    }) => {
        await showOnlyDefaultStore(page);
        await page.goto('/products');
        await expect(entry(page, 'Assets')).toBeVisible();
        await expect(entry(page, 'Price lists')).toHaveCount(0);
        await expect(entry(page, 'Listings')).toHaveCount(0);

        await entry(page, 'Settings').click();
        await expect(page).toHaveURL(new RegExp(`/stores/${DEFAULT_STORE_ID}$`));
        await expect(entry(page, 'Store')).toBeVisible();
        for (const name of ['Markets', 'Sales Channels', 'Customer pools', 'Sellers']) {
            await expect(entry(page, name)).toHaveCount(0);
        }
        await saveScreenshot(page, 'sidebar-small-shop');

        await page.keyboard.press('ControlOrMeta+k');
        const palette = page.getByRole('dialog', { name: 'Search the Dashboard' });
        await palette.getByRole('combobox').fill('Markets');
        await palette.getByRole('option', { name: /^Markets/ }).click();
        await expect(page).toHaveURL(url => url.pathname.endsWith('/markets'));
        // Still in the Settings, with the way back
        await expect(entry(page, 'Settings, back')).toBeVisible();
        await expect(entry(page, 'Markets')).toHaveCount(0);
    });

    test('links to a new price list, Seller and customer pool where a small shop needs one', async ({
        page,
    }) => {
        await showOnlyDefaultStore(page);
        await page.goto('/product-variants/1');
        await page.getByRole('button', { name: 'Add price', exact: true }).click();
        await page.getByRole('dialog').getByRole('link', { name: 'create a price list' }).click();
        await expect(page).toHaveURL(url => url.pathname.endsWith('/price-lists/new'));

        await page.goto(`/stores/${DEFAULT_STORE_ID}`);
        await page.getByRole('link', { name: 'Store list' }).click();
        await page.getByRole('link', { name: 'New Store' }).click();
        await expect(page.getByRole('link', { name: 'Create a customer pool' })).toHaveAttribute(
            'href',
            /\/customer-pools\/new$/,
        );
        await expect(page.getByRole('link', { name: 'add a Seller' })).toHaveAttribute(
            'href',
            /\/sellers\/new$/,
        );
    });

    test('adds the entries as soon as the first Seller is saved', async ({ page, browser }) => {
        const name = `E2E Sidebar Seller ${Date.now()}`;
        const shop = await showOnlyDefaultStore(page);
        await page.goto('/sellers/new');
        await expect(entry(page, 'Store')).toBeVisible();
        await expect(entry(page, 'Sellers')).toHaveCount(0);
        try {
            await page.getByRole('textbox', { name: 'Name' }).fill(name);
            shop.sellerCount = 2;
            await page.getByRole('button', { name: 'Create', exact: true }).click();
            await expect(entry(page, 'Sellers')).toBeVisible();
            await expect(entry(page, 'Customer pools')).toBeVisible();
            await expect(entry(page, 'Markets')).toHaveCount(0);
        } finally {
            const fixtures = await ScopeFixtures.open(browser);
            const { sellers } = await fixtures.gql(
                `query ($name: String!) { sellers(options: { filter: { name: { eq: $name } } }) { items { id } } }`,
                { name },
            );
            fixtures.sellerIds.push(...sellers.items.map(({ id }: { id: string }) => id));
            await fixtures.cleanUp();
        }
    });

    test('keeps Markets for staff of a small Store who have no other way to add one', async ({ browser }) => {
        const suffix = Date.now();
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const storeId = await fixtures.createStore(`e2e-sidebar-${suffix}`);
            for (const [name, permissions, titles] of [
                ['store', ['ReadStore', 'ReadSettings', 'CreateSettings'], ['Store']],
                ['markets', ['ReadSettings', 'CreateSettings'], ['Markets', 'Sales Channels']],
            ] as const) {
                const email = await fixtures.createAdministratorWithRole(
                    `e2e-sidebar-${name}-${suffix}`,
                    [...permissions],
                    { kind: 'STORE', storeId },
                );
                const { page, close } = await fixtures.signIn(browser, email);
                await entry(page, 'Settings').click();
                const group = page.getByTestId('settings-group-store');
                await expect(group.getByRole('link')).toHaveText([...titles]);
                await close();
            }
        } finally {
            await fixtures.cleanUp();
        }
    });
});
