import { type Page, expect, test } from '@playwright/test';

import { BaseDetailPage } from '../../page-objects/detail-page.base.js';
import { BaseListPage } from '../../page-objects/list-page.base.js';
import { expectPopupClosed, expectPopupOpen } from '../../utils/base-ui-popups.js';
import {
    ScopeFixtures,
    setDashboardScope,
    startInAllStores,
    startInDefaultStore,
} from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';

const detailPage = (page: Page) =>
    new BaseDetailPage(page, {
        newPath: '/roles/new',
        pathPrefix: '/roles/',
        newTitle: 'New role',
    });

// Roles have a permissions grid that doesn't fit the standard CRUD factory.
// System roles (SuperAdmin, RoleEditor) have disabled detail links and cannot
// be edited.

test.describe('Roles', () => {
    test.describe.configure({ mode: 'serial' });

    const listPage = (page: Page) =>
        new BaseListPage(page, {
            path: '/roles',
            title: 'Roles',
            newButtonLabel: 'New Role',
        });

    test('should display the roles list page', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
    });

    test('should show built-in roles', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        // RoleCodeLabel renders __super_admin_role__ as "Super Admin"
        await expect(lp.getRows().filter({ hasText: 'Super Admin' }).first()).toBeVisible();
    });

    test('should create a new role', async ({ page }) => {
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();

        await dp.fillInput('Description', 'E2E Test Role');
        await dp.fillInput('Code', 'e2e-test-role');

        // Toggle at least one permission group — find the first "Toggle all" button
        // in the permissions grid and click it to enable that group
        const permissionsGrid = dp.formItem('Permissions');
        await permissionsGrid.getByRole('button', { name: 'Toggle all' }).first().click();

        await dp.clickCreate();
        await dp.expectSuccessToast(/Successfully created role/);
        await dp.expectNavigatedToExisting();
    });

    test('should find the created role in the list', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await expect(lp.getRows().filter({ hasText: 'E2E Test Role' }).first()).toBeVisible();
    });

    test('should navigate to role detail page', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        // Custom roles use the code as the link text via RoleCodeLabel
        await lp.clickEntity('e2e-test-role');
        await expect(page).toHaveURL(/\/roles\/[^/]+$/);
    });

    test('should update the role', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await lp.clickEntity('e2e-test-role');
        await expect(page).toHaveURL(/\/roles\/[^/]+$/);

        const dp = detailPage(page);
        await dp.fillInput('Description', 'E2E Updated Role');
        await dp.clickUpdate();
        await dp.expectSuccessToast(/Successfully updated role/);
    });

    test('should show updated role in the list', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();
        await expect(lp.getRows().filter({ hasText: 'E2E Updated Role' }).first()).toBeVisible();
    });

    test('should bulk-delete the test role', async ({ page }) => {
        const lp = listPage(page);
        await lp.goto();
        await lp.expectLoaded();

        const testRoleRow = lp.getRows().filter({ hasText: 'E2E Updated Role' });
        await testRoleRow.getByRole('checkbox').click();
        await page
            .getByRole('toolbar', { name: 'Bulk actions' })
            .getByRole('button', { name: 'Actions', exact: true })
            .click();
        await page.locator('[role="menu"]').getByText('Delete', { exact: true }).click();
        await page.locator('[role="alertdialog"]').getByRole('button', { name: 'Delete' }).click();
        await lp.expectSuccessToast();

        await expect(lp.getRows().filter({ hasText: 'E2E Updated Role' })).toHaveCount(0);
    });

    // Last in this serial suite, so that its roles do not push the roles above off the list's
    // first page
    test('offers a role beyond the first 100 in the role picker', async ({ page, browser }) => {
        const fixtures = await ScopeFixtures.open(browser);
        try {
            const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
            const { roles } = await fixtures.gql(`query { roles(options: { take: 1 }) { totalItems } }`);
            const missing = Math.max(0, 101 - (roles.totalItems as number));
            let lastDescription = '';
            for (let i = 0; i <= missing; i++) {
                lastDescription = `E2E extra role ${suffix} ${i}`;
                await fixtures.createRole({
                    code: `e2e-extra-${suffix}-${i}`,
                    description: lastDescription,
                    permissions: ['ReadCatalog'],
                });
            }
            // The add row is open on a new administrator
            await page.goto('/administrators/new');
            const roleCombobox = page.getByRole('combobox', { name: 'Select a role' });
            await roleCombobox.click();
            await expectPopupOpen(roleCombobox);
            await roleCombobox.fill(lastDescription);
            await expect(page.getByRole('option', { name: lastDescription, exact: true })).toBeVisible();
        } finally {
            await fixtures.cleanUp();
        }
    });
});

// OSS-1923 — the sidebar leaves the permissions card narrower than the window, so the card's own
// width decides between the grid and the list
test.describe('Role permission switches', () => {
    const widths = [
        { width: 767, view: 'list' },
        { width: 768, view: 'list' },
        { width: 1280, view: 'list' },
        { width: 1440, view: 'grid' },
    ] as const;

    const permissionsField = (page: Page) => detailPage(page).formItem('Permissions');

    /** The number of visible switches, and the labels of those which run out of the card. */
    async function readSwitches(page: Page) {
        return permissionsField(page).evaluate(field => {
            const card = field.closest('[data-slot="card"]')!.getBoundingClientRect();
            const isOutside = ({ left, right }: DOMRect) => left < card.left || right > card.right;
            const switches = Array.from(field.querySelectorAll('[role="switch"]'))
                .filter(element => element.getClientRects().length > 0)
                .map(element => {
                    const label = element.parentElement!.querySelector('label')!;
                    // The text itself, which can be wider than the label element
                    const text = document.createRange();
                    text.selectNodeContents(label);
                    return {
                        name: label.textContent,
                        outside:
                            isOutside(element.getBoundingClientRect()) ||
                            isOutside(text.getBoundingClientRect()),
                    };
                });
            return {
                count: switches.length,
                outside: switches.filter(({ outside }) => outside).map(({ name }) => name),
            };
        });
    }

    /** The grid has the four switches of a group on one line, the list has them on two. */
    async function expectLayout(page: Page, view: 'grid' | 'list') {
        const labels = permissionsField(page).getByText(/^(Create|Read|Update|Delete)$/);
        await expect
            .poll(() =>
                labels.evaluateAll(
                    elements =>
                        new Set(
                            elements
                                .filter(element => element.getClientRects().length > 0)
                                .slice(0, 4)
                                .map(element => Math.round(element.getBoundingClientRect().top)),
                        ).size,
                ),
            )
            .toBe(view === 'grid' ? 1 : 2);
    }

    async function expectSwitchesInCard(page: Page) {
        const { count } = await readSwitches(page);
        expect(count).toBeGreaterThan(0);
        await expect.poll(async () => (await readSwitches(page)).outside).toEqual([]);
        return count;
    }

    test('stay inside the card at every window width', async ({ page }) => {
        await page.goto('/roles/new');
        const counts = new Set<number>();
        for (const { width, view } of widths) {
            await test.step(`${width}px shows the ${view}`, async () => {
                await page.setViewportSize({ width, height: 900 });
                await expectLayout(page, view);
                counts.add(await expectSwitchesInCard(page));
            });
        }
        // Each width shows each permission once
        expect(counts.size).toBe(1);
    });

    test('stay inside the card next to a long permission name', async ({ page }) => {
        const name = 'ApproveInternationalWarehouseReplenishmentRequestsAboveBudget';
        const group = 'InternationalWarehouseReplenishment';
        await page.route('**/admin-api**', async route => {
            if (!route.request().postData()?.includes('GetServerConfig')) {
                return route.fallback();
            }
            const response = await route.fetch();
            const json = await response.json();
            json.data.globalSettings.serverConfig.permissions.push(
                ...[name, `Create${group}`, `Read${group}`, `Update${group}`, `Delete${group}`].map(
                    permission => ({
                        name: permission,
                        description: permission,
                        assignable: true,
                        scopes: ['GLOBAL', 'SELLER', 'STORE'],
                    }),
                ),
            );
            await route.fulfill({ response, json });
        });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto('/roles/new');

        const field = permissionsField(page);
        await expect(field.getByRole('switch', { name })).toBeVisible();
        await expectLayout(page, 'grid');
        await expectSwitchesInCard(page);

        await page.setViewportSize({ width: 768, height: 900 });
        await expectLayout(page, 'list');
        await expectSwitchesInCard(page);
    });

    const layoutChanges = {
        // At 1280 the card is wide enough for the grid when the sidebar is closed
        'the sidebar shortcut': (page: Page) => page.keyboard.press('Control+b'),
        'a window resize': (page: Page, to: 'grid' | 'list') =>
            page.setViewportSize({ width: to === 'grid' ? 1440 : 1280, height: 900 }),
    };
    for (const [name, change] of Object.entries(layoutChanges)) {
        for (const [from, to] of [
            ['list', 'grid'],
            ['grid', 'list'],
        ] as const) {
            test(`keep the focus when ${name} turns the ${from} into the ${to}`, async ({ page }) => {
                await page.setViewportSize({ width: 1280, height: 900 });
                await page.goto('/roles/new');
                const field = permissionsField(page);
                await expectLayout(page, 'list');
                if (from === 'grid') {
                    await change(page, from);
                    await expectLayout(page, from);
                }

                const checked = field.getByRole('switch', { checked: true });
                const granted = await checked.count();
                // Near the top, in the middle and at the end of the page. The rows above change height by
                // more than the window.
                for (const permission of ['DeleteCatalog', 'UpdateOrder', 'UpdateZone']) {
                    await test.step(permission, async () => {
                        const target = field.getByRole('switch', { name: permission, exact: true });
                        await target.focus();
                        await expect(target).toBeInViewport({ ratio: 1 });

                        await change(page, to);
                        await expectLayout(page, to);
                        await expect(target).toBeFocused();
                        await expect(target).toBeInViewport({ ratio: 1 });
                        await expect(checked).toHaveCount(granted);

                        await page.keyboard.press('Shift+Tab');
                        await expect(target).not.toBeFocused();
                        await page.keyboard.press('Tab');
                        await expect(target).toBeFocused();

                        await page.keyboard.press('Space');
                        await expect(target).toBeChecked();
                        await expect(checked).toHaveCount(granted + 1);
                        await page.keyboard.press('Space');
                        await expect(target).not.toBeChecked();
                        await expect(checked).toHaveCount(granted);

                        await change(page, from);
                        await expectLayout(page, from);
                    });
                }
            });
        }
    }

    test('do not move the page to a focused switch which was scrolled away', async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto('/roles/new');
        await expectLayout(page, 'grid');
        const target = permissionsField(page).getByRole('switch', { name: 'DeleteCatalog', exact: true });
        await target.focus();
        await page.getByRole('main').hover();
        await page.mouse.wheel(0, 5000);
        await expect(target).not.toBeInViewport();

        await page.setViewportSize({ width: 1280, height: 900 });
        await expectLayout(page, 'list');
        await expect(target).toBeFocused();
        await expect(target).not.toBeInViewport();
    });

    test('show the permission tooltip on keyboard focus in both layouts', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto('/roles/new');
        const readAsset = permissionsField(page).getByRole('switch', { name: 'ReadAsset', exact: true });
        // The tooltip of ReadAsset can still be closing
        const tooltip = page.locator('[data-slot="tooltip-content"]').filter({ hasText: 'UpdateAsset' });
        for (const { width, view } of widths.slice(2)) {
            await test.step(view, async () => {
                await page.setViewportSize({ width, height: 900 });
                await expectLayout(page, view);
                await readAsset.focus();
                await page.keyboard.press('Tab');
                await expect(tooltip).toContainText('Grants permission to');
                // OSS-1933 — a page colour is too faint on the inverted tooltip background
                const color = await tooltip.evaluate(element => getComputedStyle(element).color);
                await expect(tooltip.getByText('Grants permission to')).toHaveCSS('color', color);
                await page.keyboard.press('Escape');
                await expect(tooltip).toHaveCount(0);
            });
        }
    });

    // OSS-1936 — the keyboard can open the description of a section, not only the pointer
    test('show the section help on keyboard focus in both layouts', async ({ page }) => {
        const mutations: string[] = [];
        page.on('request', request => {
            if (request.postData()?.includes('mutation')) {
                mutations.push(request.url());
            }
        });
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto('/roles/new');
        const field = permissionsField(page);
        const asset = field.getByRole('group', { name: 'Asset', exact: true });
        const help = asset.getByRole('button', { name: 'Asset', exact: true });
        const toggleAll = asset.getByRole('button', { name: 'Toggle all' });
        const tooltip = page
            .locator('[data-slot="tooltip-content"]')
            .filter({ hasText: 'Grants permissions on Asset' });
        const checked = field.getByRole('switch', { checked: true });
        const granted = await checked.count();

        for (const { width, view } of widths.slice(2)) {
            await test.step(view, async () => {
                await page.setViewportSize({ width, height: 900 });
                await expectLayout(page, view);
                await toggleAll.focus();
                await page.keyboard.press('Shift+Tab');
                await expect(help).toBeFocused();
                await expect(help).toHaveAccessibleDescription('Grants permissions on Asset');
                await expect(help).toHaveCSS('outline-style', 'solid');
                await expect(tooltip).toBeInViewport({ ratio: 1 });

                // A press shows the text, also after Escape, and does nothing else
                for (const key of ['Enter', 'Space']) {
                    await page.keyboard.press(key);
                    await expect(tooltip).toBeVisible();
                    await page.keyboard.press('Escape');
                    await expect(tooltip).toHaveCount(0);
                    await page.keyboard.press(key);
                    await expect(tooltip).toHaveCount(1);
                    await expect(tooltip).toBeVisible();
                    await expect(help).toBeFocused();
                }

                await page.keyboard.press('Tab');
                await expect(toggleAll).toBeFocused();
                await page.keyboard.press('Shift+Tab');
                await expect(tooltip).toBeVisible();
                await page.keyboard.press('Tab');
                await expect(tooltip).toHaveCount(0);

                await help.hover();
                await expect(tooltip).toBeVisible();
                await page.mouse.move(0, 0);
                await expect(tooltip).toHaveCount(0);

                // A click which opens the help before the hover does not keep it open
                await help.click();
                await expect(tooltip).toBeVisible();
                await page.mouse.move(0, 0);
                await expect(tooltip).toHaveCount(0);

                // The switch has the text of its tooltip as its description, open or closed
                const create = asset.getByRole('switch', { name: 'CreateAsset' });
                await create.focus();
                await expect(create).toHaveAccessibleDescription('Grants permission to create Asset');
                await page.keyboard.press('Escape');
                await expect(create).toHaveAccessibleDescription('Grants permission to create Asset');
            });
        }
        await expect(checked).toHaveCount(granted);
        await expect(page).toHaveURL(/\/roles\/new$/);
        expect(mutations).toEqual([]);
    });

    // OSS-1936 — a touch screen has no hover, so a tap opens the description of a section
    test.describe('on a touch screen', () => {
        test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

        test('open the section help with a tap and close with a tap elsewhere', async ({ page }) => {
            await page.goto('/roles/new');
            const field = permissionsField(page);
            const asset = field.getByRole('group', { name: 'Asset', exact: true });
            const help = asset.getByRole('button', { name: 'Asset', exact: true });
            const tooltip = page.locator('[data-slot="tooltip-content"]');
            const checked = field.getByRole('switch', { checked: true });
            const granted = await checked.count();

            await help.tap();
            await expect(tooltip).toHaveText('Grants permissions on Asset');
            await expect(tooltip).toBeInViewport({ ratio: 1 });
            await expect(checked).toHaveCount(granted);

            await asset.getByRole('switch', { name: 'CreateAsset' }).tap();
            await expect(tooltip).toHaveCount(0);
            await expect(checked).toHaveCount(granted + 1);

            // This icon is no tab stop, as the switch has the same text
            await field
                .getByRole('group', { name: 'ApproveListing', exact: true })
                .locator('svg.lucide-info')
                .tap();
            await expect(tooltip).toHaveText(
                'Grants permission to approve the Listings of Sellers in a Store',
            );
            await expect(checked).toHaveCount(granted + 1);
        });
    });
});

// A Role owned by a Store or a Seller can only be assigned there
test.describe('Role owners and assignment scopes', () => {
    test.describe.configure({ mode: 'serial' });

    const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
    const ownerStoreCode = `owner-store-${suffix}`;
    const otherStoreCode = `other-store-${suffix}`;
    const sellerName = `E2E Owner Seller ${suffix}`;
    const storeRole = `E2E store-owned role ${suffix}`;
    const sellerRole = `E2E seller-owned role ${suffix}`;
    let fixtures: ScopeFixtures;
    let administratorId = '';

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        await fixtures.createStore(ownerStoreCode);
        await fixtures.createStore(otherStoreCode);
        const sellerId = await fixtures.createSeller(sellerName);
        await fixtures.createRole(
            { code: `e2e-store-owned-${suffix}`, description: storeRole, permissions: ['ReadCatalog'] },
            { storeToken: ownerStoreCode },
        );
        // Created in the Seller's scope, so the Seller owns it
        await fixtures.createRole(
            { code: `e2e-seller-owned-${suffix}`, description: sellerRole, permissions: ['ReadCatalog'] },
            { sellerId },
        );
        administratorId = await fixtures.createAdministrator(`owners-${suffix}`, []);
    });

    test.afterAll(async () => {
        await fixtures?.cleanUp();
    });

    async function pickRole(page: Page, description: string) {
        await page.goto(`/administrators/${administratorId}`);
        await page.getByRole('button', { name: 'Add role', exact: true }).click();
        const roleCombobox = page.getByRole('combobox', { name: 'Select a role' });
        await roleCombobox.click();
        await expectPopupOpen(roleCombobox);
        await roleCombobox.fill(description);
        await page.getByRole('option', { name: description, exact: true }).click();
        await expectPopupClosed(roleCombobox);
    }

    test('a Store-owned role cannot be assigned at another Store', async ({ page }) => {
        await pickRole(page, storeRole);
        const scopeSelect = page.getByRole('combobox', { name: 'Scope' });
        await expect(scopeSelect).toHaveValue('STORE');
        await expect(scopeSelect.locator('option[value="GLOBAL"]')).toBeDisabled();
        await expect(scopeSelect.locator('option[value="SELLER"]')).toBeDisabled();
        // The owner Store is picked, and is the only Store offered
        await expect(page.getByTestId('add-role-assignment')).toContainText(ownerStoreCode);
        await page.getByRole('combobox', { name: 'Select Stores' }).click();
        await expect(page.getByRole('option', { name: ownerStoreCode })).toBeVisible();
        await expect(page.getByRole('option', { name: otherStoreCode })).toHaveCount(0);
    });

    test('a Seller-owned role is assigned for its Seller only', async ({ page }) => {
        await pickRole(page, sellerRole);
        const scopeSelect = page.getByRole('combobox', { name: 'Scope' });
        await expect(scopeSelect).toHaveValue('SELLER');
        await expect(scopeSelect.locator('option[value="GLOBAL"]')).toBeDisabled();
        await expect(scopeSelect.locator('option[value="STORE"]')).toBeDisabled();
        await page.getByRole('button', { name: 'Assign role', exact: true }).click();
        await expect(
            page
                .getByTestId('role-assignment-row')
                .filter({ hasText: sellerRole })
                .getByTestId('role-assignment-scope'),
        ).toHaveText([sellerName]);
    });

    test('a global admin creates a Seller-owned role in the Dashboard', async ({ page }) => {
        await startInAllStores(page);
        const description = `E2E picked-owner role ${suffix}`;
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();
        await dp.fillInput('Description', description);
        await dp.fillInput('Code', `e2e-picked-owner-${suffix}`);
        // In All Stores, a new role is shared
        await expect(page.getByTestId('role-owner-note')).toContainText('This role will be shared');

        // A global-only permission ticked for a shared role is dropped for a Seller-owned one
        const globalSettings = dp
            .formItem('Permissions')
            .getByRole('listitem')
            .filter({ hasText: /Global ?settings/i });
        await globalSettings.getByRole('switch').last().click();
        await page.getByRole('combobox', { name: 'Owner' }).selectOption('SELLER');
        await expect(globalSettings).toHaveCount(0);
        // Every Store can own a role, the default one too
        await page.getByRole('combobox', { name: 'Owner' }).selectOption('STORE');
        await page.getByRole('combobox', { name: 'Select Stores' }).click();
        await expect(page.getByRole('option', { name: ownerStoreCode })).toBeVisible();
        await expect(page.getByRole('option', { name: 'default-store' })).toBeVisible();
        await page.keyboard.press('Escape');
        await page.getByRole('combobox', { name: 'Owner' }).selectOption('SELLER');
        await page.getByRole('combobox', { name: 'Select Sellers' }).click();
        await page.getByRole('option', { name: sellerName, exact: true }).click();
        await expect(page.getByTestId('role-owner-picked')).toHaveText(sellerName);
        await expect(page.getByTestId('role-owner-note')).toContainText(
            `This role will be owned by ${sellerName}`,
        );
        // The grid offers only the permissions which apply for a Seller
        await dp.formItem('Permissions').getByRole('button', { name: 'Toggle all' }).first().click();
        await saveScreenshot(page, 'c1c-role-owner-picker-seller');

        await dp.clickCreate();
        await dp.expectSuccessToast(/Successfully created role/);
        await dp.expectNavigatedToExisting();
        fixtures.roleIds.push(page.url().split('/').pop() as string);
        await expect(page.getByTestId('role-owner-note')).toContainText(
            `This role is owned by ${sellerName} and can only be assigned there`,
        );
        await saveScreenshot(page, 'c1c-role-owner-note');

        // It can only be assigned for its Seller
        await pickRole(page, description);
        const scopeSelect = page.getByRole('combobox', { name: 'Scope' });
        await expect(scopeSelect).toHaveValue('SELLER');
        await expect(scopeSelect.locator('option[value="GLOBAL"]')).toBeDisabled();
        await expect(page.getByTestId('add-role-assignment')).toContainText(sellerName);
    });

    test('a new role is shared for a global admin with the sidebar on a Store', async ({ page, browser }) => {
        await startInDefaultStore(page, browser);
        const dp = detailPage(page);
        await dp.gotoNew();
        await dp.expectNewPageLoaded();
        await expect(page.getByRole('combobox', { name: 'Owner' })).toHaveValue('GLOBAL');
        await expect(page.getByTestId('role-owner-note')).toContainText('This role will be shared');
    });
});

test.describe('The owner of a new role for an administrator of two Stores', () => {
    test.describe.configure({ mode: 'serial' });

    const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
    const storeA = `role-owner-a-${suffix}`;
    const storeB = `role-owner-b-${suffix}`;
    const storeC = `role-owner-c-${suffix}`;
    let fixtures: ScopeFixtures;
    let email = '';

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        const storeAId = await fixtures.createStore(storeA);
        const storeBId = await fixtures.createStore(storeB);
        // A Store the administrator has no role in
        await fixtures.createStore(storeC);
        const editorRoleId = await fixtures.createRole({
            code: `e2e-store-role-editor-${suffix}`,
            description: `E2E Store role editor ${suffix}`,
            permissions: ['CreateRole', 'ReadRole', 'UpdateRole', 'ReadCatalog'],
        });
        await fixtures.createAdministrator(`role-owner-${suffix}`, [
            { roleId: editorRoleId, scope: { kind: 'STORE', storeId: storeAId } },
            { roleId: editorRoleId, scope: { kind: 'STORE', storeId: storeBId } },
        ]);
        email = `role-owner-${suffix}@test.com`;
    });

    test.afterAll(async () => {
        await fixtures?.cleanUp();
    });

    test('picks one of their Stores before the role can be created', async ({ browser }) => {
        const session = await fixtures.signIn(browser, email);
        const { page } = session;
        try {
            const dp = detailPage(page);
            await dp.gotoNew();
            await dp.expectNewPageLoaded();
            await dp.fillInput('Description', `E2E two-Store role ${suffix}`);
            await dp.fillInput('Code', `e2e-two-store-role-${suffix}`);

            // Only Stores can own it, and none is picked, whichever Store the sidebar is on
            await expect(page.getByRole('combobox', { name: 'Owner' })).toHaveCount(0);
            await expect(page.getByTestId('role-owner-picked')).toHaveText('None picked');
            await expect(page.getByTestId('role-owner-note')).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeDisabled();

            await page.getByRole('combobox', { name: 'Select Stores' }).click();
            await expect(page.getByRole('option', { name: storeA, exact: true })).toBeVisible();
            await expect(page.getByRole('option', { name: storeB, exact: true })).toBeVisible();
            await expect(page.getByRole('option', { name: new RegExp(storeC) })).toHaveCount(0);
            // The picker opens with an animation
            await page.evaluate(() => Promise.allSettled(document.getAnimations().map(a => a.finished)));
            await saveScreenshot(page, 'role-owner-two-stores', { fullPage: false });
            await page.getByRole('option', { name: storeB, exact: true }).click();
            await expect(page.getByTestId('role-owner-picked')).toHaveText(storeB);
            await expect(page.getByTestId('role-owner-note')).toContainText(
                `This role will be owned by ${storeB}`,
            );

            await dp.clickCreate();
            await dp.expectSuccessToast(/Successfully created role/);
            await dp.expectNavigatedToExisting();
            fixtures.roleIds.push(page.url().split('/').pop() as string);
            await expect(page.getByTestId('role-owner-note')).toContainText(
                `This role is owned by ${storeB}`,
            );
        } finally {
            await session.close();
        }
    });
});

test.describe('A new role created in another Store than the sidebar', () => {
    test.describe.configure({ mode: 'serial' });

    const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
    const storeA = `role-creator-a-${suffix}`;
    const storeB = `role-creator-b-${suffix}`;
    let fixtures: ScopeFixtures;
    let storeBId = '';
    let email = '';

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        const storeAId = await fixtures.createStore(storeA);
        storeBId = await fixtures.createStore(storeB);
        const creatorRoleId = await fixtures.createRole({
            code: `e2e-role-creator-${suffix}`,
            description: `E2E role creator ${suffix}`,
            permissions: ['CreateRole', 'ReadRole', 'UpdateRole', 'ReadCatalog'],
        });
        const readerRoleId = await fixtures.createRole({
            code: `e2e-role-reader-${suffix}`,
            description: `E2E role reader ${suffix}`,
            permissions: ['ReadRole', 'ReadCatalog'],
        });
        await fixtures.createAdministrator(`role-creator-${suffix}`, [
            { roleId: creatorRoleId, scope: { kind: 'STORE', storeId: storeAId } },
            { roleId: readerRoleId, scope: { kind: 'STORE', storeId: storeBId } },
        ]);
        email = `role-creator-${suffix}@test.com`;
    });

    test.afterAll(async () => {
        await fixtures?.cleanUp();
    });

    test('creates a role in their Store with the sidebar on a Store where they may not', async ({
        browser,
    }) => {
        const session = await fixtures.signIn(browser, email);
        const { page } = session;
        try {
            await page.goto('/roles');
            await setDashboardScope(page, { kind: 'STORE', storeId: storeBId });
            // The sidebar is on Store B, where they may not create roles
            await expect(page.getByRole('button', { name: storeB, exact: true })).toBeVisible();
            const newButton = page.getByRole('link', { name: 'New Role' });
            await expect(newButton).toBeVisible();
            await newButton.click();

            const dp = detailPage(page);
            await dp.expectNewPageLoaded();
            await dp.fillInput('Description', `E2E role of A ${suffix}`);
            await dp.fillInput('Code', `e2e-role-of-a-${suffix}`);
            // Store A is the only owner offered
            await expect(page.getByTestId('role-owner-note')).toContainText(
                `This role will be owned by ${storeA}`,
            );
            await dp.clickCreate();
            await dp.expectSuccessToast(/Successfully created role/);
            await dp.expectNavigatedToExisting();
            fixtures.roleIds.push(page.url().split('/').pop() as string);
            await expect(page.getByTestId('role-owner-note')).toContainText(
                `This role is owned by ${storeA}`,
            );
        } finally {
            await session.close();
        }
    });
});
