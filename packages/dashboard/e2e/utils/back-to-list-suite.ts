import { type Browser, expect, type Page, type Request, test } from '@playwright/test';

import { DEFAULT_STORE_ID, DEFAULT_STORE_SALES_CHANNEL_TOKEN } from '../constants.js';
import { LoginPage } from '../page-objects/login-page.js';

import { attemptAll } from './clean-up.js';
import { withOwnSession } from './own-session.js';
import { E2E_ADMIN_PASSWORD, ScopeFixtures } from './scope-fixtures.js';
import { addStoreFilter, storeFilterChip } from './store-filter.js';
import { pickDefaultContentLanguage, workAs } from './working-as.js';

const RECORD_COUNT = 14;
const PER_PAGE = 10;

interface BackToListConfig {
    title: string;
    path: string;
    searchPlaceholder: string;
    /** The name of the list query. */
    query: string;
    /** The search params of the list, with a sort order and a filter that keep every record. */
    search: Record<string, string>;
    /** The path of the page that a row opens. */
    detailPath: RegExp;
    permissions: string[];
    /** Whether the list has a Store filter, which then has to survive too. */
    hasStoreFilter?: boolean;
    /** Creates a record that the list finds by the last name of its customer. */
    create: (fixtures: ScopeFixtures, customerId: string) => Promise<string>;
    remove: (fixtures: ScopeFixtures, id: string) => Promise<unknown>;
}

/** Creates a customer in the default Store. */
async function createCustomer(fixtures: ScopeFixtures, lastName: string): Promise<string> {
    const { createCustomer: created } = await fixtures.gql(
        `mutation ($input: CreateCustomerInput!) { createCustomer(input: $input) { ... on Customer { id } } }`,
        { input: { firstName: 'E2E', lastName, emailAddress: `${lastName}@example.com` } },
        DEFAULT_STORE_SALES_CHANNEL_TOKEN,
    );
    return created.id;
}

export const deleteCustomer = (fixtures: ScopeFixtures, id: string) =>
    fixtures.gql(
        `mutation ($id: ID!) { deleteCustomer(id: $id) { result } }`,
        { id },
        DEFAULT_STORE_SALES_CHANNEL_TOKEN,
    );

/** Goes back to the list, past the pages that a sign-in or a switch of the Store opened. */
async function goBackTo(page: Page, entry: { url: string; index: number }) {
    await page.evaluate(index => history.go(index - history.state.__TSR_index), entry.index);
    await expect(page).toHaveURL(entry.url);
}

const currentEntry = async (page: Page) => ({
    url: page.url(),
    index: await page.evaluate(() => history.state.__TSR_index as number),
});

/**
 * Returns a wait until no API request has run for half a second. The `networkidle` state does not tell:
 * a page that has loaded once keeps it, whatever the app requests afterwards.
 */
function trackRequests(page: Page) {
    const running = new Set<Request>();
    let lastChange = Date.now();
    const end = (request: Request) => {
        if (running.delete(request)) lastChange = Date.now();
    };
    page.on('request', request => {
        if (!request.url().includes('/admin-api')) return;
        running.add(request);
        lastChange = Date.now();
    });
    page.on('requestfinished', end);
    page.on('requestfailed', end);
    return () =>
        expect
            .poll(() => running.size === 0 && Date.now() - lastChange > 500, { timeout: 15_000 })
            .toBe(true);
}

/** Reports whether any frame showed `label` in `testId` together with a row of the list. */
async function watchRowsUnder(page: Page, testId: string, label: string) {
    const watch = await page.evaluateHandle(
        ([target, text]) => {
            const state = { switched: false, rows: false };
            const check = () => {
                if (document.querySelector(`[data-testid="${target}"]`)?.textContent?.includes(text)) {
                    state.switched = true;
                    state.rows ||= !!document.querySelector('[data-slot="data-table-row-link"]');
                }
            };
            new MutationObserver(check).observe(document.body, {
                subtree: true,
                childList: true,
                characterData: true,
            });
            return state;
        },
        [testId, label],
    );
    return () => watch.jsonValue();
}

/** The list keeps its state when the user opens a record and goes back, and only for that user. */
export function createBackToListSuite(config: BackToListConfig) {
    const rowLinks = (page: Page) => page.locator('[data-slot="data-table-row-link"]');
    const skeletons = (page: Page) => page.locator('tbody [data-slot="skeleton"]');
    const busy = (page: Page) => page.locator('tbody[aria-busy="true"]');
    const searchInput = (page: Page) => page.getByRole('textbox', { name: config.searchPlaceholder });
    const scrollTop = (page: Page) => page.locator('main').evaluate(el => el.scrollTop);
    const isList = (request: Request) =>
        new RegExp(String.raw`query ${config.query}\b`).test(request.postData() ?? '');
    const isAt = (path: string) => (url: URL) => url.pathname.endsWith(path);

    async function withRecords(
        browser: Browser,
        run: (context: { fixtures: ScopeFixtures; prefix: string; ids: string[] }) => Promise<void>,
    ) {
        const fixtures = await ScopeFixtures.open(browser);
        const prefix = `back${Date.now().toString(36)}${Math.round(Math.random() * 1000)}`;
        const customerIds: string[] = [];
        const ids: string[] = [];
        try {
            for (let n = 1; n <= RECORD_COUNT; n++) {
                const customerId = await createCustomer(fixtures, `${prefix}-${String(n).padStart(2, '0')}`);
                customerIds.push(customerId);
                ids.push(await config.create(fixtures, customerId));
            }
            await run({ fixtures, prefix, ids });
        } finally {
            const removals = ids.map(id => () => config.remove(fixtures, id));
            // A test can have removed a record already
            await attemptAll([
                ...removals.map(remove => () => remove().catch(() => undefined)),
                ...customerIds.map(id => () => deleteCustomer(fixtures, id).catch(() => undefined)),
                () => fixtures.cleanUp(),
            ]);
        }
    }

    async function openList(page: Page, prefix: string, count = PER_PAGE) {
        await page.goto(
            `${config.path}?${new URLSearchParams({ perPage: String(PER_PAGE), ...config.search })}`,
        );
        const found = page.waitForResponse(
            response => isList(response.request()) && !!response.request().postData()?.includes(prefix),
        );
        await searchInput(page).fill(prefix);
        await found;
        await expect(page.locator('[data-slot="table-pagination"]')).toContainText(String(RECORD_COUNT));
        await expect(busy(page)).toHaveCount(0);
        await expect(rowLinks(page)).toHaveCount(count);
    }

    async function openRow(page: Page, index: number) {
        // The link of an order is only visible to screen readers, so it takes no click
        await rowLinks(page).nth(index).press('Enter');
        await expect(page).toHaveURL(url => config.detailPath.test(url.pathname));
        await expect(page.getByRole('heading', { level: 1, name: config.title, exact: true })).toHaveCount(0);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    }

    /** Holds the list requests, or those that match, until the returned function is called. */
    async function holdList(page: Page, matches: (request: Request) => boolean = () => true) {
        let release = () => {};
        const released = new Promise<void>(resolve => (release = resolve));
        await page.route('**/admin-api**', async route => {
            if (isList(route.request()) && matches(route.request())) await released;
            await route.fallback();
        });
        return release;
    }

    test.describe(`Back to the list of ${config.title}`, () => {
        test.describe.configure({ timeout: 90_000 });

        test('restores search, filter, sort, page, scroll and row focus from the cache', async ({
            browser,
        }) => {
            await withRecords(browser, async ({ prefix }) => {
                await withOwnSession(browser, async page => {
                    await page.setViewportSize({ width: 1280, height: 420 });
                    await openList(page, prefix);
                    await page.getByRole('button', { name: 'Go to next page' }).click();
                    await expect(rowLinks(page)).toHaveCount(RECORD_COUNT - PER_PAGE);
                    const rows = await rowLinks(page).allTextContents();

                    const last = rowLinks(page).last();
                    await last.scrollIntoViewIfNeeded();
                    // The router saves the scroll position at most every 100 ms
                    await page.waitForTimeout(300);
                    const before = { url: page.url(), scroll: await scrollTop(page) };
                    expect(before.scroll).toBeGreaterThan(0);
                    const params = new URL(before.url).searchParams;
                    expect(params.get('page')).toBe('2');
                    expect(params.get('sort')).toBe(config.search.sort);
                    expect(params.get('filters')).toBe(config.search.filters);
                    await openRow(page, rows.length - 1);

                    // The term is personal data: it is only in the memory of the page
                    const stored = await page.evaluate(() =>
                        [location.href, history.state, { ...localStorage }, { ...sessionStorage }]
                            .map(value => JSON.stringify(value))
                            .join(),
                    );
                    expect(stored).not.toContain(prefix);

                    const release = await holdList(page);
                    await page.goBack();
                    await expect(last).toBeFocused();
                    await expect(rowLinks(page)).toHaveText(rows);
                    await expect(
                        page.locator('main [data-slot="skeleton"], main [data-skeleton]'),
                    ).toHaveCount(0);
                    await expect(searchInput(page)).toHaveValue(prefix);
                    expect(page.url()).toBe(before.url);
                    expect(await scrollTop(page)).toBe(before.scroll);

                    const refreshed = page.waitForResponse(response => isList(response.request()));
                    release();
                    expect((await refreshed).request().postData()).toContain(prefix);
                    await expect(busy(page)).toHaveCount(0);
                    await expect(last).toBeFocused();
                    expect(await scrollTop(page)).toBe(before.scroll);
                });
            });
        });

        if (config.hasStoreFilter) {
            test('keeps the Store filter, with the rows and the search of its Store', async ({ browser }) => {
                await withRecords(browser, async ({ fixtures, prefix }) => {
                    // With one Store there is no Store filter
                    await fixtures.createStore(`${prefix}-store`);
                    await withOwnSession(browser, async page => {
                        await openList(page, prefix);
                        await addStoreFilter(page, 'default-store');
                        await expect(busy(page)).toHaveCount(0);
                        await searchInput(page).fill(prefix);
                        await expect(page.locator('[data-slot="table-pagination"]')).toContainText(
                            String(RECORD_COUNT),
                        );
                        const { url } = await currentEntry(page);
                        expect(new URL(url).searchParams.get('store')).toBeTruthy();
                        const rows = await rowLinks(page).allTextContents();
                        await openRow(page, 0);

                        await page.goBack();
                        await expect(page).toHaveURL(url);
                        await expect(storeFilterChip(page)).toContainText('default-store');
                        await expect(rowLinks(page)).toHaveText(rows);
                        await expect(searchInput(page)).toHaveValue(prefix);
                    });
                });
            });
        }

        test('focuses the row that took the place of a record that left the list', async ({ browser }) => {
            await withRecords(browser, async ({ fixtures, prefix, ids }) => {
                await withOwnSession(browser, async page => {
                    await openList(page, prefix);
                    const rows = await rowLinks(page).allTextContents();
                    await openRow(page, 3);
                    const id = ids.find(candidate => page.url().match(String.raw`/${candidate}(\?|$)`));
                    await config.remove(fixtures, id as string);

                    await page.goBack();
                    await expect(rowLinks(page).nth(3)).toHaveText(rows[4]);
                    await expect(rowLinks(page).filter({ hasText: rows[3] })).toHaveCount(0);
                    await expect(rowLinks(page).nth(3)).toBeFocused();
                });
            });
        });

        test('shows no rows of the language that was the default before', async ({ browser }) => {
            await withRecords(browser, async ({ fixtures, prefix }) => {
                const { globalSettings } = await fixtures.gql(
                    `query { globalSettings { availableLanguages } }`,
                );
                const languages: string[] = globalSettings.availableLanguages;
                const setLanguages = (availableLanguages: string[]) =>
                    fixtures.gql(
                        `mutation ($input: UpdateGlobalSettingsInput!) {
                            updateGlobalSettings(input: $input) { __typename }
                        }`,
                        { input: { availableLanguages } },
                    );
                await setLanguages([...new Set([...languages, 'de'])]);

                try {
                    await withOwnSession(browser, async page => {
                        await openList(page, prefix);
                        await pickDefaultContentLanguage(page, 'German');
                        const release = await holdList(page);
                        await page.goBack();
                        await expect(skeletons(page).first()).toBeVisible();
                        await expect(rowLinks(page)).toHaveCount(0);
                        const reply = page.waitForResponse(response => isList(response.request()));
                        release();
                        const url = new URL((await reply).request().url());
                        expect(url.searchParams.get('languageCode')).toBe('de');
                        await expect(rowLinks(page)).not.toHaveCount(0);
                    });
                } finally {
                    await setLanguages(languages);
                }
            });
        });

        test('shows no rows of the Store that was active before', async ({ browser }) => {
            await withRecords(browser, async ({ fixtures, prefix }) => {
                // A customer pool of its own, so that the Store has no customers either
                const poolId = await fixtures.createCustomerPool(`${prefix}-pool`);
                const storeCode = `${prefix}-store`;
                const storeId = await fixtures.createStore(storeCode, { poolId });
                const roleId = await fixtures.createRole({
                    code: `${prefix}-role`,
                    description: `${config.title} of two Stores`,
                    permissions: config.permissions,
                });
                await fixtures.createAdministrator(`${prefix}-staff`, [
                    { roleId, scope: { kind: 'STORE', storeId: DEFAULT_STORE_ID } },
                    { roleId, scope: { kind: 'STORE', storeId } },
                ]);
                const isInDefaultStore = (request: Request) =>
                    request.headers()['vendure-store'] === DEFAULT_STORE_ID;

                const { page, close } = await fixtures.signIn(browser, `${prefix}-staff@test.com`);
                try {
                    await workAs(page, 'default-store');
                    await openList(page, prefix);

                    // Back to the list, after a switch to the other Store on the page of the record
                    const entry = await currentEntry(page);
                    await openRow(page, 0);
                    await workAs(page, storeCode);
                    const release = await holdList(page);
                    await goBackTo(page, entry);
                    await expect(skeletons(page).first()).toBeVisible();
                    await expect(rowLinks(page)).toHaveCount(0);
                    await expect(searchInput(page)).toHaveValue('');
                    release();
                    await expect(busy(page)).toHaveCount(0);
                    await expect(rowLinks(page)).toHaveCount(0);

                    // A late reply for the default Store comes after the switch to the other one
                    await workAs(page, 'default-store');
                    await expect(rowLinks(page)).not.toHaveCount(0);
                    const releaseLate = await holdList(page, isInDefaultStore);
                    const late = page.waitForResponse(
                        response => isList(response.request()) && isInDefaultStore(response.request()),
                    );
                    await page.getByTestId('dt-column-settings-trigger').click();
                    await page.getByTestId('dt-refresh-button').click();
                    const inStore = await watchRowsUnder(page, 'scope-switcher', storeCode);
                    await workAs(page, storeCode);
                    await expect(busy(page)).toHaveCount(0);
                    releaseLate();
                    await (await late).finished();
                    await page.waitForLoadState('networkidle');
                    await expect(rowLinks(page)).toHaveCount(0);
                    expect(await inStore()).toEqual({ switched: true, rows: false });
                } finally {
                    await close();
                }
            });
        });

        test('gives neither the rows nor the search to the next administrator', async ({ browser }) => {
            await withRecords(browser, async ({ fixtures, prefix }) => {
                const first = await fixtures.createAdministratorWithRole(`${prefix}-a`, config.permissions, {
                    kind: 'GLOBAL',
                });
                const second = await fixtures.createAdministratorWithRole(`${prefix}-b`, config.permissions, {
                    kind: 'GLOBAL',
                });
                const { page, close } = await fixtures.signIn(browser, first);
                try {
                    await openList(page, prefix);
                    const entry = await currentEntry(page);
                    await openRow(page, 0);
                    await page
                        .locator('[data-sidebar="footer"] [data-sidebar="menu-button"]')
                        .filter({ hasText: `${prefix}-a` })
                        .click();
                    await page.getByRole('menuitem', { name: 'Log out' }).click();
                    const login = new LoginPage(page);
                    await login.expectVisible();
                    const requestsEnd = trackRequests(page);
                    await login.login(second, E2E_ADMIN_PASSWORD);
                    await expect(page).not.toHaveURL(isAt('/login'), { timeout: 15_000 });
                    // The sign-in opens the start page again after it has loaded all queries
                    await requestsEnd();

                    const release = await holdList(page);
                    await goBackTo(page, entry);
                    await expect(skeletons(page).first()).toBeVisible();
                    await expect(rowLinks(page)).toHaveCount(0);
                    await expect(searchInput(page)).toHaveValue('');
                    const reply = page.waitForResponse(response => isList(response.request()));
                    release();
                    expect((await reply).request().postData()).not.toContain(prefix);
                    await expect(rowLinks(page)).not.toHaveCount(0);
                } finally {
                    await close();
                }
            });
        });

        test('hides the rows when the server refuses the refresh, also on a slow second visit', async ({
            browser,
        }) => {
            await withRecords(browser, async ({ prefix }) => {
                await withOwnSession(browser, async page => {
                    await openList(page, prefix);
                    await openRow(page, 0);
                    let refused = true;
                    await page.route('**/admin-api**', route =>
                        refused && isList(route.request())
                            ? route.fulfill({
                                  json: {
                                      data: null,
                                      errors: [
                                          {
                                              message: 'Refused by the test',
                                              extensions: { code: 'FORBIDDEN' },
                                          },
                                      ],
                                  },
                              })
                            : route.fallback(),
                    );
                    await page.goBack();
                    await expect(page.getByText('Could not load search results')).toBeVisible();
                    await expect(rowLinks(page)).toHaveCount(0);

                    await page.goForward();
                    await expect(page).toHaveURL(url => config.detailPath.test(url.pathname));
                    refused = false;
                    const release = await holdList(page);
                    await page.goBack();
                    await expect(skeletons(page).first()).toBeVisible();
                    await expect(rowLinks(page)).toHaveCount(0);
                    release();
                    await expect(rowLinks(page)).toHaveCount(PER_PAGE);
                });
            });
        });
    });
}
