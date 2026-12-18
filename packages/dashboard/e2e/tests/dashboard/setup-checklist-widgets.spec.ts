import { expect, type Page, type Request, test } from '@playwright/test';

import { showOnlyDefaultStore } from '../../utils/scope-fixtures.js';

/**
 * OSS-1947: the answer of the store setup check can arrive after the widgets. It must not replace
 * the widgets, send their queries again or move them.
 *
 * Every page here sees the default Store only. Home checks the setup of one Store, and a Store which
 * another suite creates or deletes while Home loads can change which Store that is.
 */
test.beforeEach(({ page }) => showOnlyDefaultStore(page));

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

const WARNING = {
    code: 'store.search.index-incomplete',
    severity: 'WARNING',
    message: 'The search index is incomplete',
    dashboardUrl: null,
};

/** Answers the check with `findings`, after `release` was called. */
async function holdStoreReadiness(page: Page, findings: Array<typeof FINDING | typeof WARNING> = [FINDING]) {
    let release!: () => void;
    const released = new Promise<void>(resolve => (release = resolve));
    await page.route('**/admin-api**', async route => {
        if (operationOf(route.request()) !== READINESS) {
            return route.fallback();
        }
        await released;
        const ready = !findings.some(finding => finding.severity === 'ERROR');
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ data: { storeReadiness: { ready, findings } } }),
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

const lateNotice = (page: Page) => page.locator('[data-sonner-toast]').filter({ hasText: 'Store setup' });

const checklistIsFirst = (page: Page) =>
    page.locator('main [data-slot="card"]').evaluateAll(cards => {
        const top = (card: Element) => card.getBoundingClientRect().y;
        const checklist = cards.find(card => card.matches('[data-testid="setup-checklist"]'));
        return (
            !!checklist &&
            cards.length > 1 &&
            cards.every(card => card === checklist || top(card) > top(checklist))
        );
    });

const expectChecklistAfterWidgets = async (page: Page) => {
    const { checklistTop, widgetBottoms } = await page.locator('main').evaluate(main => {
        const boxes = (selector: string) =>
            [...main.querySelectorAll(selector)].map(card => card.getBoundingClientRect());
        return {
            checklistTop: boxes('[data-testid="setup-checklist"]')[0]?.top,
            widgetBottoms: boxes('[data-slot="card"]:not([data-testid])').map(box => box.bottom),
        };
    });
    expect(widgetBottoms.length).toBeGreaterThan(0);
    expect(checklistTop).toBeGreaterThanOrEqual(Math.max(...widgetBottoms));
};

const openSetup = async (page: Page) => {
    if (!(await page.locator('[data-sidebar="footer"]').isVisible())) {
        await page.getByRole('button', { name: 'Toggle sidebar' }).first().click();
    }
    await page.locator('[data-sidebar="footer"] [data-sidebar="menu-button"]').click();
    await page.getByRole('menuitem', { name: 'Setup' }).click();
    await expect(page).toHaveURL(/setup=true/);
};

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
    { width: 390, height: 844 },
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
        expect(positions.length).toBeGreaterThan(0);

        release();
        const notice = lateNotice(page);
        await expect(notice).toBeVisible();
        expect(await widgetPositions(page)).toEqual(positions);
        const checklist = page.getByTestId('setup-checklist');
        await expect(checklist).toHaveCount(1);
        await expectChecklistAfterWidgets(page);

        await notice.getByRole('button', { name: 'View details' }).click();
        await expect(checklist.getByText('No payment method', { exact: true }).first()).toBeInViewport();
        await expect(notice).toHaveCount(0);

        // Opened on purpose, the checklist goes above the same widgets
        await openSetup(page);
        await expect(checklist).toHaveCount(1);
        await expect.poll(() => checklistIsFirst(page)).toBe(true);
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

    await openSetup(page);
    await expect(page.getByTestId('setup-checklist')).toContainText('No setup gaps found.');
    await expect(page.locator('[data-marked]')).toHaveCount(marked);

    await page.goBack();
    await expect(page.getByTestId('setup-checklist')).toHaveCount(0);
    await expect(page.locator('[data-marked]')).toHaveCount(marked);
    expect(counts).toEqual(times(1));
});

test('a late finding stays on the page after its message, and takes no focus', async ({ page }) => {
    await page.clock.install();
    const release = await holdStoreReadiness(page);
    await page.goto('/');
    await expect(widgetCards(page).first()).toBeVisible();

    const dateRange = page.locator('[data-slot="date-range-picker"]').getByRole('button');
    await dateRange.focus();
    release();
    await expect(lateNotice(page)).toContainText('Fix these before this channel can take orders.');
    await expect(dateRange).toBeFocused();
    await page.clock.fastForward(10_000);
    await expect(lateNotice(page)).toHaveCount(0);
    await expect(page.getByTestId('setup-checklist')).toContainText('No payment method');
    await expectChecklistAfterWidgets(page);
    await expect(dateRange).toBeFocused();
});

for (const { from, folded } of [
    { from: 'top', folded: false },
    { from: 'bottom', folded: false },
    { from: 'bottom', folded: true },
] as const) {
    test(`the keyboard goes from the message to the late checklist, from the ${from} of the page${folded ? ', folded before' : ''}`, async ({
        page,
    }) => {
        const header = page.getByTestId('setup-checklist').getByRole('button', { name: /Store setup/ });
        if (folded) {
            (await holdStoreReadiness(page))();
            await page.goto('/');
            await header.click();
            await expect(header).toHaveAttribute('aria-expanded', 'false');
        }
        const release = await holdStoreReadiness(page);
        await page.goto('/');

        const main = page.locator('main[data-slot="app-shell-main"]');
        const customer = widgetCards(page).locator('a[href*="/customers/"]').last();
        await expect(customer).toBeVisible();
        const start = from === 'top' ? page.getByRole('button', { name: 'Refresh' }) : customer;
        await start.focus();
        await main.evaluate((element, top) => element.scrollTo({ top }), from === 'top' ? 0 : 1e6);
        await expect(start).toBeFocused();
        const scrolled = await main.evaluate(element => element.scrollTop);
        if (from === 'top') {
            expect(scrolled).toBe(0);
        } else {
            expect(scrolled).toBeGreaterThan(0);
        }

        release();
        await expect(lateNotice(page)).toBeVisible();
        await expect(start).toBeFocused();

        // Sonner moves the focus to its messages with Alt+T
        await page.keyboard.press('Alt+T');
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        await expect(lateNotice(page).getByRole('button', { name: 'View details' })).toBeFocused();
        await page.keyboard.press('Enter');

        await expect(header).toBeFocused();
        await expect(header).toHaveAttribute('aria-expanded', String(!folded));
        await expect(page.getByTestId('setup-checklist')).toBeInViewport({ ratio: 1 });
        await expect(lateNotice(page)).toHaveCount(0);
        await expect(header).toBeFocused();
        await expect(page).toHaveURL(url => !url.searchParams.has('setup'));
        if (!folded) {
            await page.keyboard.press('Tab');
            await expect(
                page.getByTestId('setup-checklist').locator('a[href*="/payment-methods"]'),
            ).toBeFocused();
        }
    });
}

/**
 * Records the late message as it starts to go away, when Sonner still keeps it on screen for a
 * moment: whether a click at its middle, on screen, reaches the page under it. Stops after the
 * first one.
 */
async function watchNoticeExit(page: Page) {
    await page.evaluate(() => {
        const observer = new MutationObserver(records => {
            for (const { target } of records) {
                if (
                    target instanceof HTMLElement &&
                    target.matches('.setup-checklist-late-notice[data-removed="true"]')
                ) {
                    const box = target.getBoundingClientRect();
                    const x = box.x + box.width / 2;
                    const y = box.y + box.height / 2;
                    const isOnScreen = x >= 0 && y >= 0 && x < window.innerWidth && y < window.innerHeight;
                    const hit = document.elementFromPoint(x, y);
                    Object.assign(window, {
                        noticeExitLetsClickThrough: isOnScreen && !!hit && !target.contains(hit),
                    });
                    observer.disconnect();
                    return;
                }
            }
        });
        observer.observe(document.body, {
            subtree: true,
            attributes: true,
            attributeFilter: ['data-removed'],
        });
    });
    return () =>
        page.evaluate(() => (window as { noticeExitLetsClickThrough?: boolean }).noticeExitLetsClickThrough);
}

/** Whether a click at the middle of the element reaches it, and not something over it. */
const receivesClick = (locator: ReturnType<Page['locator']>) =>
    locator.evaluate(element => {
        const box = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    });

// The message must not cover the menu at the bottom of the small-screen sidebar
for (const order of ['message first', 'sidebar first'] as const) {
    test(`the account menu of the small-screen sidebar can be reached, ${order}`, async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        const release = await holdStoreReadiness(page);
        await page.goto('/');
        await expect(widgetCards(page).first()).toBeVisible();
        const notice = lateNotice(page);
        const account = page.locator('[data-sidebar="footer"] [data-sidebar="menu-button"]');
        const openSidebar = async () => {
            await page.locator('button[data-sidebar="trigger"]').first().click();
            await expect(account).toBeVisible();
        };

        if (order === 'message first') {
            release();
            await expect(notice).toBeVisible();
            const noticeExitLetsClickThrough = await watchNoticeExit(page);
            await openSidebar();
            // The message may still be on its way out
            await account.click({ timeout: 1000 });
            await expect(notice).toHaveCount(0);
            expect(await noticeExitLetsClickThrough()).toBe(true);
        } else {
            await openSidebar();
            release();
            await expect(page.getByTestId('setup-checklist')).toHaveCount(1);
            await expect(notice).toHaveCount(0);
            await account.focus();
            await page.keyboard.press('Enter');
        }
        await expect(page.getByRole('menuitem', { name: 'Setup' })).toBeVisible();
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await expect(account).toBeHidden();

        // A message that was on screen is not told again; one held back is told now
        if (order === 'message first') {
            await expect(notice).toHaveCount(0);
        } else {
            await expect(notice).toContainText('Fix these before this channel can take orders.');
        }
        await expect(page.getByTestId('setup-checklist')).toHaveCount(1);
        await expectChecklistAfterWidgets(page);
    });
}

/** Whether the late message, in its place, is what a click at the middle of the element reaches. */
const isUnderNotice = (locator: ReturnType<Page['locator']>) =>
    locator.evaluate(element => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return !!hit?.closest('[data-sonner-toast].setup-checklist-late-notice[data-mounted="true"]');
    });

test('the message gives way to a control under it that takes the focus', async ({ page }) => {
    await page.setViewportSize({ width: 767, height: 900 });
    const release = await holdStoreReadiness(page);
    await page.goto('/');
    const tableSettings = widgetCards(page)
        .filter({ hasText: 'Latest Orders' })
        .getByRole('button', { name: 'Table settings' });
    await expect(tableSettings).toBeInViewport();
    const noticeExitLetsClickThrough = await watchNoticeExit(page);
    release();
    await expect(lateNotice(page)).toBeVisible();
    // Once the message has moved into its place
    await expect.poll(() => isUnderNotice(tableSettings)).toBe(true);

    await tableSettings.focus();
    await expect(lateNotice(page)).toHaveCount(0);
    expect(await noticeExitLetsClickThrough()).toBe(true);
    await expect(tableSettings).toBeFocused();
    await expect.poll(() => receivesClick(tableSettings)).toBe(true);
    await page.keyboard.press('Enter');
    await expect(tableSettings).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('setup-checklist')).toHaveCount(1);
});

// OSS-1947 — the late message must not hide the control that has the focus when it arrives
test('the message comes above a control that has the focus', async ({ page }) => {
    await page.setViewportSize({ width: 767, height: 900 });
    const release = await holdStoreReadiness(page);
    await page.goto('/');
    const tableSettings = widgetCards(page)
        .filter({ hasText: 'Latest Orders' })
        .getByRole('button', { name: 'Table settings' });
    await expect(tableSettings).toBeInViewport();
    await tableSettings.focus();
    await expect(tableSettings).toBeFocused();

    release();
    const notice = lateNotice(page);
    await expect(notice).toContainText('Fix these before this channel can take orders.');
    // Once the message is in its place
    await expect
        .poll(async () => {
            const [message, control] = await Promise.all([notice.boundingBox(), tableSettings.boundingBox()]);
            return !!message && !!control && message.y + message.height <= control.y;
        })
        .toBe(true);
    await expect(notice).toBeInViewport({ ratio: 1 });
    await expect(tableSettings).toBeFocused();
    await expect(tableSettings).toBeInViewport({ ratio: 1 });
    expect(await receivesClick(tableSettings)).toBe(true);
    await expect(notice).toHaveCount(1);
    await expectChecklistAfterWidgets(page);

    // Sonner moves the focus to its messages with Alt+T
    await page.keyboard.press('Alt+T');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(notice.getByRole('button', { name: 'View details' })).toBeFocused();
    await page.keyboard.press('Enter');
    const header = page.getByTestId('setup-checklist').getByRole('button', { name: /Store setup/ });
    await expect(header).toBeFocused();
    await expect(page.getByTestId('setup-checklist')).toBeInViewport();
    await expect(notice).toHaveCount(0);
    await expect(header).toBeFocused();
    await expect(page.getByTestId('setup-checklist')).toHaveCount(1);
});

const LANGUAGES_READ = 'GlobalSettingsLanguages';
const LANGUAGE_SAVE = 'UpdateGlobalSettingsLanguages';

/**
 * Holds the save of the language settings until `release`, then answers it here: the server keeps
 * its settings. `saves` counts the saves that were held. The settings are read as English only, as
 * another suite adds German to those of the server.
 */
async function holdLanguageSave(page: Page) {
    let release!: () => void;
    const released = new Promise<void>(resolve => (release = resolve));
    let saves = 0;
    await page.route('**/admin-api**', async route => {
        const operation = operationOf(route.request());
        const globalSettings = { __typename: 'GlobalSettings', id: '1' };
        if (operation === LANGUAGES_READ) {
            return route.fulfill({
                json: { data: { globalSettings: { ...globalSettings, availableLanguages: ['en'] } } },
            });
        }
        if (operation !== LANGUAGE_SAVE) {
            return route.fallback();
        }
        saves++;
        await released;
        await route.fulfill({
            json: {
                data: { updateGlobalSettings: { ...globalSettings, availableLanguages: ['en', 'de'] } },
            },
        });
    });
    return { release, saves: () => saves };
}

/** Saves one more language in the small-screen language dialog: its message comes when the save is released. */
async function saveLanguage(page: Page) {
    await page.locator('button[data-sidebar="trigger"]').first().click();
    await page.getByRole('button', { name: /^Content:/ }).click();
    await page.getByRole('menuitem', { name: 'Manage Languages' }).click();
    const dialog = page.getByRole('dialog', { name: 'Manage Languages' });
    // The Global Languages field, by its label. It comes only once the global settings load, and
    // the Market Languages field can come first.
    const globalLanguages = dialog.getByRole('combobox', { name: 'Select Available Languages', exact: true });
    await globalLanguages.fill('Germ');
    await page.getByRole('option', { name: 'German', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Remove German' })).toBeVisible();
    // Closes the list of languages, then the dialog while the save waits
    await page.keyboard.press('Escape');
    await dialog.getByRole('button', { name: 'Save Changes' }).click();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-sidebar="sidebar"][data-mobile="true"]')).toHaveCount(0);
    // A pointer over the messages would hold them on screen
    await page.mouse.move(0, 0);
}

const box = async (locator: ReturnType<Page['locator']>) => (await locator.boundingBox()) ?? undefined;

/** Whether the message is on screen to stay: mounted, not on its way out, and done moving. */
const isSettled = (message: ReturnType<Page['locator']>) =>
    message.evaluate(
        element =>
            element instanceof HTMLElement &&
            element.dataset.mounted === 'true' &&
            element.dataset.removed === 'false' &&
            element.getAnimations().length === 0,
    );

/** Whether the message lies wholly above the control. */
const isAbove = async (message: ReturnType<Page['locator']>, control: ReturnType<Page['locator']>) => {
    const [a, b] = await Promise.all([box(message), box(control)]);
    return !!a && !!b && a.y + a.height <= b.y;
};

/** The lowest bottom edge of the late message on each frame, until the other message is gone. */
const watchNoticeBottom = (page: Page) =>
    page.evaluate(
        () =>
            new Promise<number>(resolve => {
                let lowest = 0;
                const step = () => {
                    const toasts = [...document.querySelectorAll('[data-sonner-toast]')];
                    const notice = toasts.find(t => t.classList.contains('setup-checklist-late-notice'));
                    if (notice) {
                        lowest = Math.max(lowest, notice.getBoundingClientRect().bottom);
                    }
                    if (toasts.every(t => t === notice)) {
                        resolve(lowest);
                        return;
                    }
                    requestAnimationFrame(step);
                };
                step();
            }),
    );

// OSS-1947 — with another message on screen the late message stacks as usual. Once it is alone it
// comes above the control that has the focus.
for (const order of ['the other message first', 'the late message first'] as const) {
    test(`the message comes above the focused control once it is alone, ${order}`, async ({ page }) => {
        await page.setViewportSize({ width: 767, height: 900 });
        const releaseCheck = await holdStoreReadiness(page);
        const languageSave = await holdLanguageSave(page);
        await page.goto('/');
        const tableSettings = widgetCards(page)
            .filter({ hasText: 'Latest Orders' })
            .getByRole('button', { name: 'Table settings' });
        await expect(tableSettings).toBeInViewport();
        await saveLanguage(page);
        await expect.poll(() => languageSave.saves()).toBe(1);
        await tableSettings.focus();
        await expect(tableSettings).toBeFocused();

        const notice = lateNotice(page);
        const other = page
            .locator('[data-sonner-toast]')
            .filter({ hasText: 'Global language settings updated' });
        if (order === 'the other message first') {
            languageSave.release();
            await expect(other).toBeVisible();
            releaseCheck();
            await expect(notice).toContainText('Fix these before this channel can take orders.');
        } else {
            releaseCheck();
            await expect(notice).toContainText('Fix these before this channel can take orders.');
            await expect
                .poll(async () => (await isSettled(notice)) && (await isAbove(notice, tableSettings)))
                .toBe(true);
            languageSave.release();
            await expect(other).toBeVisible();
        }

        // The two stack as usual: the newer one at the bottom, the older one just above it
        const [newer, older] = order === 'the other message first' ? [notice, other] : [other, notice];
        await expect
            .poll(async () => {
                if (!(await isSettled(older)) || !(await isSettled(newer))) {
                    return 'moving';
                }
                const [a, b] = await Promise.all([box(older), box(newer)]);
                return !!a && !!b && a.y + a.height <= b.y && b.y - (a.y + a.height) < 16;
            })
            .toBe(true);

        // The other message goes after its time; the late message stays and clears the control. When
        // it was there first, it does not come down over the control while the other one leaves.
        const lowestBottom = order === 'the late message first' ? watchNoticeBottom(page) : undefined;
        await expect(other).toHaveCount(0, { timeout: 10_000 });
        await expect(notice).toHaveCount(1);
        if (lowestBottom) {
            expect(await lowestBottom).toBeLessThanOrEqual((await box(tableSettings))?.y ?? 0);
        }
        await expect
            .poll(async () => (await isSettled(notice)) && (await isAbove(notice, tableSettings)))
            .toBe(true);
        await expect(notice).toBeInViewport({ ratio: 1 });
        await expect(tableSettings).toBeFocused();
        expect(await receivesClick(tableSettings)).toBe(true);
        await page.keyboard.press('Enter');
        await expect(tableSettings).toHaveAttribute('aria-expanded', 'true');
        await page.keyboard.press('Escape');
        await expect(tableSettings).toBeFocused();
        await expectChecklistAfterWidgets(page);

        await page.keyboard.press('Alt+T');
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        await expect(notice.getByRole('button', { name: 'View details' })).toBeFocused();
        await page.keyboard.press('Enter');
        const header = page.getByTestId('setup-checklist').getByRole('button', { name: /Store setup/ });
        await expect(header).toBeFocused();
        await expect(notice).toHaveCount(0);
        await expect(header).toBeFocused();
        await expect(page.getByTestId('setup-checklist')).toHaveCount(1);
    });
}

test('a late warning that turns into a blocking finding is announced again', async ({ page, context }) => {
    await page.clock.install();
    const findings: Array<typeof FINDING | typeof WARNING> = [WARNING];
    const release = await holdStoreReadiness(page, findings);
    await page.goto('/');
    await expect(widgetCards(page).first()).toBeVisible();
    release();
    const notice = lateNotice(page);
    await expect(notice).toContainText('This channel can take orders.');
    await page.clock.fastForward(10_000);
    await expect(notice).toHaveCount(0);

    // A report without errors is fresh for ten minutes; coming back online checks a stale one again
    findings[0] = FINDING;
    await page.clock.fastForward(10 * 60_000);
    await context.setOffline(true);
    await context.setOffline(false);
    await expect(notice).toContainText('Fix these before this channel can take orders.');
    await expect(notice).toHaveCount(1);
    await expect(page.getByTestId('setup-checklist')).toContainText('No payment method');
    await expectChecklistAfterWidgets(page);

    await page.locator('[data-slot="sidebar-group"]').getByRole('link', { name: 'Orders' }).first().click();
    await expect(page).toHaveURL(/orders/);
    await expect(notice).toHaveCount(0);
});

test('a late finding keeps a layout that is being edited', async ({ page }) => {
    const release = await holdStoreReadiness(page);
    await page.goto('/');
    await expect(widgetCards(page).first()).toBeVisible();
    const marked = await markWidgets(page);
    await page.getByRole('button', { name: 'Edit layout' }).click();
    await page.getByRole('button', { name: 'Remove widget' }).first().click();
    await expect(page.locator('[data-marked]')).toHaveCount(marked - 1);

    release();
    await lateNotice(page).getByRole('button', { name: 'View details' }).click();
    await expect(page.getByTestId('setup-checklist')).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Save Layout' })).toBeVisible();
    await expect(page.locator('[data-marked]')).toHaveCount(marked - 1);
});
