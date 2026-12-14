import { expect, type Page, type Request, test } from '@playwright/test';

/**
 * OSS-1947: the answer of the store setup check can arrive after the widgets. It must not replace
 * the widgets, send their queries again or move them.
 */

const WIDGET_OPERATIONS = [
    'GetLatestCustomers',
    'GetLatestOrders',
    'GetLowStockVariants',
    'GetOrderChartData',
    'GetOrderSummaryComparison',
    'GetTopProductsOrders',
];

const READINESS = 'StoreReadinessForSetupChecklist';

const operationOf = (request: Request) =>
    request.url().includes('admin-api')
        ? /(?:query|mutation)\s+(\w+)/.exec(request.postData() ?? '')?.[1]
        : undefined;

const FINDING = {
    code: 'store.no-payment-method',
    severity: 'ERROR',
    message: 'No payment method',
    dashboardUrl: '/payment-methods',
};

/** Answers the check with `findings`, after `release` was called. */
async function holdStoreReadiness(page: Page, findings = [FINDING]) {
    let release!: () => void;
    const released = new Promise<void>(resolve => (release = resolve));
    await page.route('**/admin-api**', async route => {
        if (operationOf(route.request()) !== READINESS) {
            return route.fallback();
        }
        await released;
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ data: { storeReadiness: { ready: !findings.length, findings } } }),
        });
    });
    return release;
}

function countWidgetRequests(page: Page) {
    const counts: Record<string, number> = Object.fromEntries(WIDGET_OPERATIONS.map(name => [name, 0]));
    page.on('request', request => {
        const operation = operationOf(request);
        if (operation && operation in counts) {
            counts[operation]++;
        }
    });
    return counts;
}

const times = (count: number) => Object.fromEntries(WIDGET_OPERATIONS.map(name => [name, count]));

const widgetCards = (page: Page) => page.locator('main [data-slot="card"]:not([data-testid])');

/** Marks the DOM nodes of the widgets, to tell them from new ones later. */
const markWidgets = (page: Page) =>
    widgetCards(page).evaluateAll(cards => {
        cards.forEach(card => card.setAttribute('data-marked', ''));
        return cards.length;
    });

const widgetPositions = (page: Page) =>
    widgetCards(page).evaluateAll(cards => cards.map(card => Math.round(card.getBoundingClientRect().y)));

/** Collects the parts of the widgets that show or take focus while the first card is hidden. */
async function watchHiddenWidgets(page: Page) {
    await page.addInitScript(() => {
        const exposed = new Set<string>();
        Object.assign(window, { exposedWhileHidden: exposed });
        const check = () => {
            const layout = document.querySelector('main [inert]:has([data-slot="card"])');
            const cards = [...document.querySelectorAll('main [data-slot="card"]:not([data-testid])')];
            for (const card of cards) {
                if (getComputedStyle(cards[0]).visibility !== 'hidden') {
                    break;
                }
                if (!layout?.contains(card)) {
                    exposed.add('a card that is not inert');
                }
                for (const element of card.querySelectorAll('*')) {
                    if (getComputedStyle(element).visibility !== 'hidden') {
                        exposed.add(element.getAttribute('data-slot') ?? element.tagName);
                    }
                }
            }
            requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
    });
    return () =>
        page.evaluate(() => [
            ...(window as unknown as { exposedWhileHidden: Set<string> }).exposedWhileHidden,
        ]);
}

for (const viewport of [
    { width: 1440, height: 900 },
    // The filters are a row above the widgets here
    { width: 767, height: 900 },
]) {
    test(`a late setup check leaves the widgets alone at ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        const counts = countWidgetRequests(page);
        const exposedWhileHidden = await watchHiddenWidgets(page);
        const release = await holdStoreReadiness(page);
        await page.goto('/');

        // The widgets do not wait for the check for ever
        await expect(widgetCards(page).first()).toBeVisible();
        expect(await exposedWhileHidden()).toEqual([]);
        await expect.poll(() => counts).toEqual(times(1));
        const marked = await markWidgets(page);
        const positions = await widgetPositions(page);

        release();
        const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Store setup' });
        await expect(toast).toBeVisible();
        expect(await widgetPositions(page)).toEqual(positions);
        await expect(page.getByTestId('setup-checklist')).toHaveCount(0);

        // Opened by the person, the checklist shows above the same widgets
        await toast.getByRole('button', { name: 'View details' }).click();
        const checklist = page.getByTestId('setup-checklist');
        await expect(checklist.getByText('No payment method', { exact: true }).first()).toBeVisible();
        await expect(toast).toHaveCount(0);
        const checklistBox = (await checklist.boundingBox())!;
        expect((await widgetPositions(page))[0]).toBeGreaterThan(checklistBox.y + checklistBox.height);
        await expect(page.locator('[data-marked]')).toHaveCount(marked);
        await expect(widgetCards(page)).toHaveCount(marked);
        expect(counts).toEqual(times(1));
    });
}

test('refresh and the date range load the widgets again without replacing them', async ({ page }) => {
    const counts = countWidgetRequests(page);
    const release = await holdStoreReadiness(page);
    release();
    await page.goto('/');
    await expect(page.getByTestId('setup-checklist')).toBeVisible();
    await expect(widgetCards(page).first()).toBeVisible();
    await expect.poll(() => counts).toEqual(times(1));
    // A query that still loads is not sent again by a refresh
    await page.waitForLoadState('networkidle');
    const marked = await markWidgets(page);

    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect.poll(() => counts).toEqual(times(2));
    await expect(widgetCards(page).first()).toBeVisible();

    await page.locator('[data-slot="date-range-picker"]').getByRole('button').click();
    await page.getByRole('button', { name: 'Last month' }).click();
    await expect.poll(() => counts.GetOrderChartData).toBe(3);
    await expect(widgetCards(page).first()).toBeVisible();
    await expect(page.locator('[data-marked]')).toHaveCount(marked);
});

test('opening and leaving the checklist keeps the widgets', async ({ page }) => {
    const counts = countWidgetRequests(page);
    const release = await holdStoreReadiness(page, []);
    release();
    await page.goto('/');
    await expect(widgetCards(page).first()).toBeVisible();
    await expect.poll(() => counts).toEqual(times(1));
    await expect(page.getByTestId('setup-checklist')).toHaveCount(0);
    const marked = await markWidgets(page);

    await page.locator('[data-sidebar="footer"] [data-sidebar="menu-button"]').click();
    await page.getByRole('menuitem', { name: 'Setup' }).click();
    await expect(page.getByTestId('setup-checklist')).toContainText('No setup gaps found.');
    await expect(page.locator('[data-marked]')).toHaveCount(marked);

    await page.goBack();
    await expect(page.getByTestId('setup-checklist')).toHaveCount(0);
    await expect(page.locator('[data-marked]')).toHaveCount(marked);
    expect(counts).toEqual(times(1));
});
