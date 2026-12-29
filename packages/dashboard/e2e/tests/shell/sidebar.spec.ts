import { expect, type Page, test } from '@playwright/test';

import { LS_KEY_ACTIVE_SCOPE, LS_KEY_USER_SETTINGS } from '../../../src/lib/storage-keys.js';
import { withOwnSession } from '../../utils/own-session.js';
import { E2E_ADMIN_PASSWORD, ScopeFixtures } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

const switcher = (page: Page) => page.getByTestId('scope-switcher');
const search = (page: Page) => page.getByRole('textbox', { name: 'Search Stores and Sellers' });

async function openSwitcher(page: Page) {
    await switcher(page).getByRole('button').first().click();
    await expect(search(page)).toBeVisible();
    // Wait for the opening animation, so that screenshots show the menu fully opaque
    await expect(page.getByRole('menu')).toHaveCSS('opacity', '1');
}

async function switchTo(page: Page, label: string) {
    await openSwitcher(page);
    await search(page).fill(label);
    await page.getByRole('menuitem', { name: label }).click();
    await expect(switcher(page)).toContainText(label);
}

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

    test('keeps the active Store across a reload and sends it in the Store header', async ({ browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            await withOwnSession(browser, async page => {
                const storeCode = `e2e-sidebar-scope-${Date.now()}`;
                const storeId = await fixtures.createStore(storeCode);
                const storeScope = { kind: 'STORE', storeId };
                const savedScopes = () =>
                    page.evaluate(
                        ([scopeKey, settingsKey]) => ({
                            active: JSON.parse(localStorage.getItem(scopeKey) ?? 'null'),
                            inSettings: JSON.parse(localStorage.getItem(settingsKey) ?? '{}').activeScope,
                        }),
                        [LS_KEY_ACTIVE_SCOPE, LS_KEY_USER_SETTINGS],
                    );

                // Switch in the UI, from whichever scope the session starts in: a scope written to
                // localStorage while the app loads is overwritten by the one the app has
                await page.goto('/');
                await switchTo(page, storeCode);
                await expect.poll(savedScopes).toEqual({ active: storeScope, inSettings: storeScope });

                // The switcher shows the Store's code only once the switch's ActiveScope response is
                // in, so the next ActiveScope request is the reload's
                const [request] = await Promise.all([
                    page.waitForRequest(r => !!r.postData()?.includes('query ActiveScope')),
                    page.reload(),
                ]);
                expect(request.headers()['vendure-store']).toBe(storeId);
                expect(request.headers()['vendure-sales-channel-token']).toBeUndefined();
                // The scope is still covered, so it is kept rather than replaced by the first Store
                await expect(switcher(page)).toContainText(storeCode);
                await page.waitForLoadState('networkidle');
                expect(await savedScopes()).toEqual({ active: storeScope, inSettings: storeScope });
            });
        } finally {
            await fixtures.cleanUp();
        }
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

// The scope switcher, the Market picker and the content language menu
test.describe('Scope switcher', () => {
    test.describe.configure({ mode: 'serial' });

    const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
    const alphaCode = `e2e-a3-alpha-${suffix}`;
    const betaCode = `e2e-a3-beta-${suffix}`;
    const sellerName = `E2E A3 Seller ${suffix}`;
    const storeAdminName = `a3-store-admin-${suffix}`;
    const sellerAdminName = `a3-seller-admin-${suffix}`;
    const globalAdminName = `a3-global-admin-${suffix}`;
    const twoStoreAdminName = `a3-two-store-admin-${suffix}`;
    let fixtures: ScopeFixtures;

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        const alphaId = await fixtures.createStore(alphaCode);
        const betaId = await fixtures.createStore(betaCode);
        await fixtures.gql(`mutation ($input: CreateMarketInput!) { createMarket(input: $input) { id } }`, {
            input: {
                storeId: betaId,
                code: `ch-${suffix}`,
                currencyCode: 'CHF',
                defaultLanguageCode: 'en',
                pricesIncludeTax: true,
            },
        });
        const sellerId = await fixtures.createSeller(sellerName);
        const storeRole = await fixtures.createRole({
            code: `a3-store-${suffix}`,
            description: 'A3 Store role',
            permissions: ['ReadCatalog'],
        });
        const sellerRole = await fixtures.createRole(
            { code: `a3-seller-${suffix}`, description: 'A3 Seller role', permissions: ['ReadCatalog'] },
            { sellerId },
        );
        await fixtures.createAdministrator(storeAdminName, [
            { roleId: storeRole, scope: { kind: 'STORE', storeId: alphaId } },
        ]);
        await fixtures.createAdministrator(sellerAdminName, [
            { roleId: sellerRole, scope: { kind: 'SELLER', sellerId } },
        ]);
        await fixtures.createAdministrator(globalAdminName, [
            { roleId: storeRole, scope: { kind: 'GLOBAL' } },
        ]);
        // Without ReadSettings or ReadSalesChannel, which reading Store.defaultSalesChannel needs
        const twoStoreRole = await fixtures.createRole({
            code: `a3-two-store-${suffix}`,
            description: 'A3 two-Store role',
            permissions: ['ReadCatalog', 'ReadStore'],
        });
        await fixtures.createAdministrator(twoStoreAdminName, [
            { roleId: twoStoreRole, scope: { kind: 'STORE', storeId: alphaId } },
            { roleId: twoStoreRole, scope: { kind: 'STORE', storeId: betaId } },
        ]);
    });

    test.afterAll(async () => {
        await fixtures?.cleanUp();
    });

    const asAdmin = (name: string) => ({ username: `${name}@test.com`, password: E2E_ADMIN_PASSWORD });

    test('offers All Stores, the Stores and the Sellers to a global admin, and searches them', async ({
        browser,
    }) => {
        await withOwnSession(browser, async page => {
            await page.goto('/products');
            await openSwitcher(page);
            await expect(page.getByRole('menuitem', { name: 'All Stores' })).toBeVisible();
            await saveScreenshot(page, 'a3-switcher-open');

            await search(page).fill(suffix);
            await expect(page.getByRole('menuitem', { name: alphaCode })).toBeVisible();
            await expect(page.getByRole('menuitem', { name: betaCode })).toBeVisible();
            await expect(page.getByRole('menuitem', { name: sellerName })).toBeVisible();

            await search(page).fill(alphaCode);
            await expect(page.getByRole('menuitem', { name: alphaCode })).toBeVisible();
            await expect(page.getByRole('menuitem', { name: betaCode })).toHaveCount(0);
            await expect(page.getByRole('menuitem', { name: sellerName })).toHaveCount(0);
            await saveScreenshot(page, 'a3-switcher-search');

            // The default Store has no code to show, so its label is searched too
            await search(page).fill('Default');
            await expect(page.getByRole('menuitem', { name: 'default-store' })).toBeVisible();
            await page.keyboard.press('Escape');
        });
    });

    test('switches the product list to another Store, and shows the Market picker for two Markets only', async ({
        browser,
    }) => {
        await withOwnSession(browser, async page => {
            await page.goto('/products');
            const rows = page.locator('tbody tr');
            await expect(rows.first()).toBeVisible();
            // Wait for the rows to replace the loading placeholders
            await expect(rows.first().locator('td').nth(2)).not.toHaveText('');
            const firstProduct = (await rows.first().locator('td').nth(2).innerText()).trim();
            expect(firstProduct).not.toBe('');

            await switchTo(page, betaCode);
            // The new Store sells none of the default Store's products
            await expect(page.getByText(firstProduct, { exact: true })).toHaveCount(0);
            const marketPicker = page.getByTestId('market-picker');
            await expect(marketPicker).toBeVisible();
            await marketPicker.click();
            await expect(page.getByRole('option', { name: new RegExp(`ch-${suffix}`) })).toBeVisible();
            await saveScreenshot(page, 'a3-market-picker');
            await page.keyboard.press('Escape');

            await switchTo(page, alphaCode);
            await expect(marketPicker).toHaveCount(0);

            await openSwitcher(page);
            await page.getByRole('menuitem', { name: 'All Stores' }).click();
            await expect(switcher(page)).toContainText('All Stores');
            await expect(page.getByRole('menu')).toHaveCount(0);
            await expect(rows.first().locator('td').nth(2)).not.toHaveText('');
            await saveScreenshot(page, 'a3-all-stores-active');
        });
    });

    // Orders, metrics, Promotions and payment and shipping methods belong to a Store, so a global
    // admin of several Stores with no saved scope opens in the first Store
    test('opens in the first Store for a global admin of several Stores with no saved scope', async ({
        browser,
    }) => {
        await withOwnSession(
            browser,
            async page => {
                await page.goto('/products');
                await expect(switcher(page)).toContainText('default-store');
                await expect
                    .poll(() => page.evaluate(key => localStorage.getItem(key), LS_KEY_ACTIVE_SCOPE))
                    .toContain('"kind":"STORE"');
                await saveScreenshot(page, 'default-scope-global-admin');
            },
            asAdmin(globalAdminName),
        );
    });

    test('opens in the first Store for an admin of several Stores with no saved scope', async ({
        browser,
    }) => {
        await withOwnSession(
            browser,
            async page => {
                await page.goto('/products');
                await expect(switcher(page)).toContainText(alphaCode);
                await saveScreenshot(page, 'default-scope-store-admin');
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
                await openSwitcher(page);
                await expect(page.getByRole('menuitem', { name: betaCode })).toBeVisible();
                await saveScreenshot(page, 'store-admin-switcher-open');
                await page.keyboard.press('Escape');

                // A refused Store would make the provider move on to the next one
                const afterReload = await activeScopeResponse(page, () => page.reload());
                expect(afterReload.errors).toBeUndefined();
                await expect(switcher(page)).toContainText(alphaCode);
            },
            asAdmin(twoStoreAdminName),
        );
    });

    test('shows no switcher to the admin of one Store', async ({ browser }) => {
        await withOwnSession(
            browser,
            async page => {
                await expect(page.locator('[data-slot="sidebar"]')).toBeVisible();
                await expect(page.getByTestId('content-language-menu')).toBeVisible();
                await expect(switcher(page)).toHaveCount(0);
                await saveScreenshot(page, 'a3-single-scope-hidden');
            },
            asAdmin(storeAdminName),
        );
    });

    test('shows no switcher but the content languages to the admin of one Seller', async ({ browser }) => {
        await withOwnSession(
            browser,
            async page => {
                await expect(page.locator('[data-slot="sidebar"]')).toBeVisible();
                await expect(switcher(page)).toHaveCount(0);
                // A Seller outside a Store has no Market, so the GlobalSettings languages are offered
                await page.getByTestId('content-language-menu').click();
                await expect(
                    page.getByRole('menuitem').filter({ hasNotText: 'Manage Languages' }).first(),
                ).toBeVisible();
            },
            asAdmin(sellerAdminName),
        );
    });
});
