import { expect, type Page, type Request, test } from '@playwright/test';

import { LS_KEY_SESSION_TOKEN } from '../../../src/lib/storage-keys.js';
import { DEFAULT_STORE_SALES_CHANNEL_TOKEN, VENDURE_PORT } from '../../constants.js';
import { deleteCustomer } from '../../utils/back-to-list-suite.js';
import { ScopeFixtures } from '../../utils/scope-fixtures.js';

const rowLinks = (page: Page) => page.locator('[data-slot="data-table-row-link"]');
const skeletons = (page: Page) => page.locator('tbody [data-slot="skeleton"]');
const searchInput = (page: Page) => page.getByRole('textbox', { name: 'Search customers...' });
const isQuery = (name: string) => (request: Request) =>
    new RegExp(String.raw`query ${name}\b`).test(request.postData() ?? '');
const isCustomers = isQuery('GetCustomerList');
const isProducts = isQuery('ProductList');
const isSessionCheck = isQuery('SessionCheck');

/** Holds the requests that match until the returned function is called. */
async function hold(page: Page, matches: (request: Request) => boolean) {
    let release = () => {};
    const released = new Promise<void>(resolve => (release = resolve));
    await page.route('**/admin-api**', async route => {
        if (matches(route.request())) await released;
        await route.fallback();
    });
    return release;
}

/** Reports whether any frame of the customer list showed `text` in a row or in the search input. */
async function watchCustomers(page: Page, text: string) {
    const seen = await page.evaluateHandle(target => {
        const state = { row: false, term: false };
        const look = () => {
            if (location.pathname.endsWith('/customers')) {
                state.row ||= !!document.querySelector('main tbody')?.textContent?.includes(target);
                state.term ||= [...document.querySelectorAll('input')].some(i => i.value.includes(target));
            }
            requestAnimationFrame(look);
        };
        look();
        return state;
    }, text);
    return () => seen.jsonValue();
}

const cases = [
    { name: 'shows nothing of another list after the session has expired', session: 'expired' },
    { name: 'shows nothing of another list to another user', session: 'other user' },
    { name: 'restores another list after a missing permission', session: 'same user' },
] as const;

// The server replies FORBIDDEN to a list both without a session and without the permission
for (const { name, session } of cases) {
    test(name, async ({ browser }) => {
        test.setTimeout(90_000);
        const fixtures = await ScopeFixtures.open(browser);
        const term = `session${Date.now().toString(36)}${Math.round(Math.random() * 1000)}`;
        const { createCustomer } = await fixtures.gql(
            `mutation ($input: CreateCustomerInput!) { createCustomer(input: $input) { ... on Customer { id } } }`,
            { input: { firstName: 'E2E', lastName: term, emailAddress: `${term}@example.com` } },
            DEFAULT_STORE_SALES_CHANNEL_TOKEN,
        );
        try {
            // A sign-out ends all sessions of a user, so not those that other tests use
            const user = await fixtures.createAdministratorWithRole(
                `${term}-a`,
                ['ReadCustomer', 'ReadCatalog'],
                { kind: 'GLOBAL' },
            );
            const { page, close } = await fixtures.signIn(browser, user);
            try {
                await page.goto('/customers');
                const found = page.waitForResponse(
                    response =>
                        isCustomers(response.request()) && !!response.request().postData()?.includes(term),
                );
                await searchInput(page).fill(term);
                await found;
                await expect(page.locator('tbody[aria-busy="true"]')).toHaveCount(0);
                await expect(rowLinks(page)).toHaveCount(1);
                const products = page.waitForResponse(response => isProducts(response.request()));
                await page
                    .locator('[data-sidebar="sidebar"]')
                    .getByRole('link', { name: 'Products', exact: true })
                    .click();
                await products;
                await expect(rowLinks(page).first()).toBeVisible();
                await expect(page.locator('tbody[aria-busy="true"]')).toHaveCount(0);

                if (session === 'expired') {
                    // Only the server knows that the session ended
                    const token = await page.evaluate(key => localStorage.getItem(key), LS_KEY_SESSION_TOKEN);
                    const ended = await page.request.post(`http://localhost:${VENDURE_PORT}/admin-api`, {
                        headers: { Authorization: `Bearer ${token}` },
                        data: { query: 'mutation { logout { success } }' },
                    });
                    expect((await ended.json()).data.logout.success).toBe(true);
                } else if (session === 'other user') {
                    // As after a sign-in in another tab, by a user who may read customers only
                    const other = await fixtures.createAdministratorWithRole(`${term}-b`, ['ReadCustomer'], {
                        kind: 'GLOBAL',
                    });
                    const signedIn = await fixtures.signIn(browser, other);
                    const token = await signedIn.page.evaluate(
                        key => localStorage.getItem(key),
                        LS_KEY_SESSION_TOKEN,
                    );
                    await signedIn.close();
                    await page.evaluate(([key, value]) => localStorage.setItem(key, value as string), [
                        LS_KEY_SESSION_TOKEN,
                        token,
                    ] as const);
                } else {
                    await page.route('**/admin-api**', route =>
                        isProducts(route.request())
                            ? route.fulfill({
                                  json: {
                                      data: null,
                                      errors: [{ message: 'No', extensions: { code: 'FORBIDDEN' } }],
                                  },
                              })
                            : route.fallback(),
                    );
                }

                const sent: string[] = [];
                page.on('request', request => {
                    if (isCustomers(request)) sent.push(request.postData() ?? '');
                });
                const releaseCustomers = await hold(page, isCustomers);
                const releaseCheck = await hold(page, isSessionCheck);
                const seen = await watchCustomers(page, term);

                const check = page.waitForRequest(isSessionCheck);
                const refused = page.waitForResponse(response => isProducts(response.request()));
                await page.getByTestId('dt-column-settings-trigger').click();
                await page.getByTestId('dt-refresh-button').click();
                expect(await (await refused).json()).toMatchObject({
                    errors: [{ extensions: { code: 'FORBIDDEN' } }],
                });
                await check;

                // The customer list opens before the session check has an answer
                await page.goBack();
                await expect(skeletons(page).first()).toBeVisible();
                await expect(searchInput(page)).toHaveValue('');
                expect(await seen()).toEqual({ row: false, term: false });
                expect(sent).toEqual([]);

                const request = page.waitForRequest(isCustomers);
                releaseCheck();
                await request;
                if (session === 'same user') {
                    // From the memory: the reply of the server is still held
                    await expect(rowLinks(page)).toHaveCount(1);
                    await expect(searchInput(page)).toHaveValue(term);
                    expect(sent[0]).toContain(term);
                    releaseCustomers();
                    return;
                }
                await expect(skeletons(page).first()).toBeVisible();
                expect(await seen()).toEqual({ row: false, term: false });
                releaseCustomers();
                await expect(skeletons(page)).toHaveCount(0);
                if (session === 'expired') {
                    await expect(page.getByText("We couldn't load this list")).toBeVisible();
                } else {
                    await expect(rowLinks(page).first()).toBeVisible();
                }
                await expect(searchInput(page)).toHaveValue('');
                expect((await seen()).term).toBe(false);
                expect(sent.join()).not.toContain(term);
            } finally {
                await close();
            }
        } finally {
            await deleteCustomer(fixtures, createCustomer.id).catch(() => undefined);
            await fixtures.cleanUp();
        }
    });
}
