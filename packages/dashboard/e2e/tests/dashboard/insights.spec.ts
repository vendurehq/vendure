import { expect, Page, test } from '@playwright/test';

import { LoginPage } from '../../page-objects/login-page.js';
import { withOwnSession } from '../../utils/own-session.js';
import { ScopeFixtures, showOnlyDefaultStore, startInAllStores } from '../../utils/scope-fixtures.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

test.describe('Dashboard Insights', () => {
    // OSS-1767: SVG text anchors follow the reading direction, even on a physical left axis.
    // The e2e server has no DashboardPlugin, so the chart data is mocked.
    test('keeps the metric labels as clear of the Y-axis in Arabic as in English', async ({ page }) => {
        await page.route('**/admin-api**', async route => {
            if ((route.request().postData() ?? '').includes('GetOrderChartData')) {
                const entries = Array.from({ length: 10 }, (_, i) => ({
                    label: new Date(Date.UTC(2026, 11, i + 1)).toISOString(),
                    value: (i + 1) * 123456,
                }));
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        data: { dashboardMetricSummary: [{ type: 'OrderTotal', entries }] },
                    }),
                });
            } else {
                await route.fallback();
            }
        });
        const measureClearance = async (language: 'en' | 'ar') => {
            await page.evaluate(lang => {
                localStorage.setItem('vendure-user-settings', JSON.stringify({ displayLanguage: lang }));
            }, language);
            await page.goto('/');
            await expect(page.locator('html')).toHaveAttribute('dir', language === 'ar' ? 'rtl' : 'ltr');
            // OSS-1943: the page can replace the chart after its first render, and a detached axis
            // measures 0px. So each attempt finds the axis and measures it in one synchronous call.
            // It waits for a visible axis only, and returns the clearance whatever its value.
            const measurement = await page.waitForFunction(
                () => {
                    const axis = document.querySelector('.recharts-yAxis');
                    const line = axis
                        ?.querySelector('.recharts-cartesian-axis-line')
                        ?.getBoundingClientRect();
                    const labels = Array.from(axis?.querySelectorAll('text') ?? [], label =>
                        label.getBoundingClientRect(),
                    );
                    // A label with `visibility: hidden` still has a size.
                    const isFirstLabelVisible = axis
                        ?.querySelector('text')
                        ?.checkVisibility({ visibilityProperty: true });
                    // The line is vertical, so its width can be 0.
                    const isRendered =
                        !!line?.height &&
                        !!isFirstLabelVisible &&
                        labels.every(label => label.width > 0 && label.height > 0);
                    return isRendered
                        ? { clearance: Math.min(...labels.map(label => line.left - label.right)) }
                        : null;
                },
                undefined,
                { timeout: 5_000 },
            );
            return (await measurement.jsonValue())!.clearance;
        };

        await page.goto('/');
        const english = await measureClearance('en');
        const arabic = await measureClearance('ar');
        expect(english).toBeGreaterThan(0);
        expect(arabic).toBeCloseTo(english, 0);
    });

    test('should display the date range picker', async ({ page }) => {
        await page.goto('/');
        await expect(page.getByTestId('page-heading')).toBeVisible();

        const dateRangePicker = page.locator('[data-slot="date-range-picker"]').getByRole('button');
        await expect(dateRangePicker).toBeVisible();
    });

    test('should toggle edit layout mode', async ({ page }) => {
        await page.goto('/');
        await expect(page.getByTestId('page-heading')).toBeVisible();

        // Click the icon-only "Edit layout" button
        const editButton = page.getByRole('button', { name: 'Edit layout' });
        await expect(editButton).toBeVisible();
        await editButton.click();

        // Button should change to "Save Layout"
        await expect(page.getByRole('button', { name: 'Save Layout' })).toBeVisible();

        // Click "Save Layout" to exit edit mode
        await page.getByRole('button', { name: 'Save Layout' }).click();

        // Button should return to the "Edit layout" icon button
        await expect(page.getByRole('button', { name: 'Edit layout' })).toBeVisible();
    });
});

test.describe('Setup checklist', () => {
    // The checklist is of one Store, which the Stores of "Store of Home" below must not change
    test.beforeEach(({ page }) => showOnlyDefaultStore(page));

    const finding = (code: string, severity: 'ERROR' | 'WARNING', message: string) => ({
        code,
        severity,
        message,
        dashboardUrl: '/tax-rates',
    });

    /** Answers the checklist's storeReadiness query with `body`, and passes every other request on. */
    async function mockStoreReadiness(page: Page, body: unknown) {
        await page.route('**/admin-api**', async route => {
            if ((route.request().postData() ?? '').includes('StoreReadinessForSetupChecklist')) {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify(body),
                });
            } else {
                await route.fallback();
            }
        });
    }

    const storeReadinessResponse = (page: Page) =>
        page.waitForResponse(
            response =>
                response.url().includes('admin-api') &&
                (response.request().postData() ?? '').includes('StoreReadinessForSetupChecklist'),
        );

    test('lists the findings, remembers the fold, and opens again for a new finding', async ({ page }) => {
        const taxFinding = finding(
            'store.tax.inclusive-rate-unknown',
            'ERROR',
            'No zone rate on the default tax zone',
        );
        const passwordFinding = finding(
            'store.auth.default-superadmin-password',
            'WARNING',
            'Default password',
        );
        await mockStoreReadiness(page, {
            data: { storeReadiness: { ready: false, findings: [taxFinding, passwordFinding] } },
        });
        await page.goto('/');
        const checklist = page.getByTestId('setup-checklist');
        await expect(checklist).toBeVisible();
        await expect(checklist.getByRole('listitem')).toHaveCount(2);
        await expect(checklist.getByText('Unknown tax-inclusive rate')).toBeVisible();
        await expect(checklist.getByText('No zone rate on the default tax zone')).toBeVisible();
        await expect(checklist.getByRole('link', { name: 'Add tax rate' })).toHaveAttribute(
            'href',
            /\/tax-rates$/,
        );
        await expect(checklist.getByRole('button', { name: /Hide for now|Dismiss/ })).toHaveCount(0);
        // The card header is the fold row: there is no separate "Action needed" row.
        await expect(checklist.getByText('Action needed')).toHaveCount(0);

        // Folding is the only way to put the list away. The card stays, with a count per tone.
        const fold = checklist.getByRole('button', { name: /Store setup/ });
        await fold.click();
        await expect(fold).toHaveAttribute('aria-expanded', 'false');
        await expect(fold).toContainText('1 error');
        await expect(fold).toContainText('1 warning');

        // The fold is remembered for this Store.
        await page.reload();
        await expect(checklist.getByRole('button', { name: /Store setup/ })).toHaveAttribute(
            'aria-expanded',
            'false',
        );

        // A new finding opens the list again.
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await showOnlyDefaultStore(page);
        await mockStoreReadiness(page, {
            data: {
                storeReadiness: {
                    ready: false,
                    findings: [
                        taxFinding,
                        passwordFinding,
                        finding('store.no-payment-method', 'ERROR', 'No payment method'),
                    ],
                },
            },
        });
        await page.reload();
        await expect(checklist.getByRole('button', { name: /Store setup/ })).toHaveAttribute(
            'aria-expanded',
            'true',
        );
        await expect(checklist.getByRole('listitem')).toHaveCount(3);
    });

    test('stays out of the way on a server without the storeReadiness query', async ({ page }) => {
        await mockStoreReadiness(page, {
            errors: [{ message: 'Cannot query field "storeReadiness" on type "Query".' }],
        });
        const answered = storeReadinessResponse(page);
        await page.goto('/');
        await answered;
        await expect(page.getByTestId('page-heading')).toBeVisible();
        await page.waitForLoadState('networkidle');
        await expect(page.getByTestId('setup-checklist')).toBeHidden();

        // Opened on purpose, it says that the server cannot check the setup.
        await page.goto('/?setup=true');
        await expect(page.getByTestId('setup-checklist')).toContainText(
            'This server cannot check the Store setup.',
        );
    });

    test('shows the report of the server when opened', async ({ page }) => {
        await page.goto('/?setup=true');
        const checklist = page.getByTestId('setup-checklist');
        // The e2e suite signs in as the superadmin with the default password.
        await expect(checklist.getByText('Default superadmin password')).toBeVisible();
        await expect(checklist).not.toContainText('This server cannot check the Store setup.');
    });

    // #5945 — the storeReadiness query needs ReadSettings, so an administrator without it gets
    // no card, not even when it is opened from the URL, and no "Setup" item in the user menu
    test('stays hidden for an administrator without ReadSettings', async ({ page, browser }) => {
        const client = new VendureAdminClient(page);
        await client.login();
        const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
        const password = 'test-password';
        const emailAddress = `no-read-settings-${suffix}@test.com`;
        const { stores } = await client.gql(
            `query { stores(options: { sort: { id: ASC }, take: 1 }) { items { id } } }`,
        );
        const defaultStoreId = stores.items[0].id as string;
        const { createRole } = await client.gql(
            `mutation ($input: CreateRoleInput!) { createRole(input: $input) { id } }`,
            {
                input: {
                    code: `no-read-settings-${suffix}`,
                    description: 'Role without ReadSettings',
                    permissions: ['ReadCatalog', 'ReadOrder'],
                },
            },
        );
        const { createAdministrator } = await client.gql(
            `mutation ($input: CreateAdministratorInput!) { createAdministrator(input: $input) { id } }`,
            {
                input: {
                    firstName: 'No',
                    lastName: 'Settings',
                    emailAddress,
                    password,
                    roleAssignments: [
                        { roleId: createRole.id, scope: { kind: 'STORE', storeId: defaultStoreId } },
                    ],
                },
            },
        );
        const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
        try {
            const limitedPage = await context.newPage();
            const loginPage = new LoginPage(limitedPage);
            await loginPage.goto();
            await loginPage.login(emailAddress, password);
            await expect(limitedPage).not.toHaveURL(/\/login/);

            await limitedPage.goto('/?setup=true');
            await expect(limitedPage.getByTestId('page-heading')).toBeVisible();
            await limitedPage.waitForLoadState('networkidle');
            await expect(limitedPage.getByTestId('setup-checklist')).toHaveCount(0);

            await limitedPage.locator('[data-sidebar="footer"] [data-sidebar="menu-button"]').click();
            await expect(limitedPage.getByRole('menuitem', { name: 'Profile' })).toBeVisible();
            await expect(limitedPage.getByRole('menuitem', { name: 'Setup' })).toHaveCount(0);
        } finally {
            await context.close();
            await client.gql(`mutation ($ids: [ID!]!) { deleteAdministrators(ids: $ids) { result } }`, {
                ids: [createAdministrator.id],
            });
            await client.gql(`mutation ($ids: [ID!]!) { deleteRoles(ids: $ids) { result } }`, {
                ids: [createRole.id],
            });
        }
    });
});

// OSS-2005 — Home lists the Stores of the administrator side by side, and shows one of them below.
// The Dashboard's scope stays as it is.
test.describe('Store of Home', () => {
    const suffix = `${Date.now()}-${Math.round(Math.random() * 1000)}`;
    const storeCode = `e2e-home-${suffix}`;
    let fixtures: ScopeFixtures;
    let defaultStoreId: string;
    let storeId: string;

    test.beforeAll(async ({ browser }) => {
        fixtures = await ScopeFixtures.open(browser);
        defaultStoreId = await fixtures.defaultStoreId();
        storeId = await fixtures.createStore(storeCode);
    });

    test.afterAll(async () => {
        await fixtures?.cleanUp();
    });

    const readinessFinding = (message: string) => ({
        code: 'store.no-payment-method',
        severity: 'ERROR',
        message,
        dashboardUrl: '/payment-methods',
    });

    /** Answers the readiness check with a finding which names the Store of the request's header. */
    async function mockReadinessPerStore(page: Page) {
        await page.route('**/admin-api**', async route => {
            const body = route.request().postDataJSON() as { query?: string } | null;
            if (!body?.query?.includes('StoreReadinessForSetupChecklist')) {
                return route.fallback();
            }
            // The server checks the Store of the header, whose permissions apply
            const checkedStoreId = route.request().headers()['vendure-store'] ?? 'of no header';
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    data: {
                        storeReadiness: {
                            ready: false,
                            findings: [readinessFinding(`Finding of Store ${checkedStoreId}`)],
                        },
                    },
                }),
            });
        });
    }

    /** The orders of the Stores. The e2e server has no DashboardPlugin, so they are mocked. */
    async function mockStoreSummaries(page: Page) {
        await page.route('**/admin-api**', async route => {
            const body = route.request().postDataJSON() as {
                query?: string;
                variables?: { input: { storeIds?: string[] } };
            } | null;
            if (!body?.query?.includes('HomeStoreSummaries')) {
                return route.fallback();
            }
            const summary = (id: string, code: string, currencyCode: string, orderCount: number) => ({
                store: { id, code, defaultMarket: { id, currencyCode } },
                orderCount,
                revenue: [{ currencyCode, totalWithTax: orderCount * 1000 }],
            });
            const summaries = [
                summary(defaultStoreId, '__default_store__', 'USD', 3),
                summary(storeId, storeCode, 'USD', 12),
            ];
            const storeIds = body.variables?.input.storeIds;
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    data: {
                        dashboardStoreSummaries: storeIds
                            ? summaries.filter(({ store }) => storeIds.includes(store.id))
                            : summaries,
                    },
                }),
            });
        });
    }

    const storeTable = (page: Page) => page.getByTestId('store-overview');
    const selectedRow = (page: Page) => storeTable(page).locator('tbody tr[data-state="selected"]');

    /** The next widget request, which shows the Store that Home's widgets ask for. */
    const widgetRequest = (page: Page) =>
        page.waitForRequest(
            request =>
                request.url().includes('admin-api') &&
                (request.postData() ?? '').includes('GetOrderSummaryComparison'),
        );

    test('shows the Stores side by side, and the picked one below', async ({ browser }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await mockReadinessPerStore(page);
            await mockStoreSummaries(page);
            await page.goto(`/?store=${defaultStoreId}`);
            const checklist = page.getByTestId('setup-checklist');
            await expect(checklist).toContainText(`Finding of Store ${defaultStoreId}`, { timeout: 10_000 });
            // Each Store has its own orders and amount, in its own currency
            const row = storeTable(page).locator('tbody tr').filter({ hasText: storeCode });
            await expect(row.getByRole('cell')).toHaveText([storeCode, 'USD', '$120.00', '12']);
            await expect(selectedRow(page)).not.toContainText(storeCode);

            const pickedStoreRequest = widgetRequest(page);
            // The whole row is the link
            await row.click();
            await expect(page).toHaveURL(new RegExp(`[?&]store=${storeId}\\b`));
            await expect(selectedRow(page)).toContainText(storeCode);
            await expect(page.getByTestId('home-store')).toContainText(storeCode);
            await expect(checklist).toContainText(`Finding of Store ${storeId}`, { timeout: 10_000 });
            expect((await pickedStoreRequest).headers()['vendure-store']).toBe(storeId);
            // The Dashboard stays on All Stores
            await expect(page.getByTestId('scope-switcher')).not.toContainText(storeCode);
            await saveScreenshot(page, 'oss-2005-6-home-picked-store');

            // A link or a reload keeps the Store
            await page.reload();
            await expect(selectedRow(page)).toContainText(storeCode, { timeout: 10_000 });
            await expect(checklist).toContainText(`Finding of Store ${storeId}`, { timeout: 10_000 });
        });
    });

    test('has the date range above the table which it changes, also on a small screen', async ({
        browser,
    }) => {
        await withOwnSession(browser, async page => {
            await page.setViewportSize({ width: 390, height: 844 });
            await startInAllStores(page);
            await mockStoreSummaries(page);
            await page.goto('/');
            await expect(selectedRow(page)).toHaveCount(1);
            const dateRange = await page.locator('[data-slot="date-range-picker"]').boundingBox();
            const table = await storeTable(page).boundingBox();
            expect(dateRange!.y + dateRange!.height).toBeLessThan(table!.y);
        });
    });

    test('shows the first Store in the All Stores scope, as Home never adds up several Stores', async ({
        browser,
    }) => {
        await withOwnSession(browser, async page => {
            await startInAllStores(page);
            await mockReadinessPerStore(page);
            const firstRequest = widgetRequest(page);
            await page.goto('/');
            await expect(page.getByTestId('scope-switcher')).toContainText('All Stores');
            await expect(page.getByTestId('setup-checklist')).toContainText(
                `Finding of Store ${defaultStoreId}`,
                { timeout: 10_000 },
            );
            expect((await firstRequest).headers()['vendure-store']).toBe(defaultStoreId);
            await expect(selectedRow(page)).toHaveCount(1);
            await saveScreenshot(page, 'oss-2005-6-home-all-stores');
        });
    });

    test('has no table of Stores for the administrator of one Store', async ({ browser }) => {
        const emailAddress = await fixtures.createAdministratorWithRole(
            `home-store-admin-${suffix}`,
            ['ReadSettings', 'ReadOrder', 'ReadCustomer', 'ReadCatalog'],
            { kind: 'STORE', storeId },
        );
        const { page, close } = await fixtures.signIn(browser, emailAddress);
        try {
            await mockReadinessPerStore(page);
            await page.goto('/');
            await expect(page.getByTestId('setup-checklist')).toContainText(`Finding of Store ${storeId}`, {
                timeout: 10_000,
            });
            await expect(storeTable(page)).toHaveCount(0);
            await expect(page.getByTestId('home-store')).toHaveCount(0);
        } finally {
            await close();
        }
    });
});
