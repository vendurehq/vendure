import { expect, type Locator, type Page, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

import { LS_KEY_USER_SETTINGS } from '../../../src/lib/storage-keys.js';
import { DEFAULT_STORE_SALES_CHANNEL_TOKEN } from '../../constants.js';
import { saveScreenshot } from '../../utils/screenshot.js';
import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

/** The least width of a title in px: room for one or two words. */
const MIN_TITLE_WIDTH = 80;

const LONG_NAME = 'Acme Industrial Supply and Workshop Equipment Trading Company of North America';

const header = (page: Page) => page.locator('[data-slot="app-shell-header"]');
const trail = (page: Page) => header(page).locator('[data-slot="breadcrumb-list"]');
const title = (page: Page) => header(page).locator('[data-slot="breadcrumb-page"]');
const actions = (page: Page) => header(page).locator('[data-slot="page-actions"]');

async function box(locator: Locator) {
    const rect = await locator.boundingBox();
    if (!rect) {
        throw new Error('The element has no box');
    }
    return { ...rect, right: rect.x + rect.width, centerX: rect.x + rect.width / 2 };
}

/** How far the title is from the center of the content area, in px. */
async function offCenter(page: Page) {
    const [text, area] = await Promise.all([box(title(page)), box(header(page))]);
    return Math.abs(text.centerX - area.centerX);
}

// OSS-2105 — the page title is centered on the content area, in the style of a breadcrumb
test.describe('Page title in the header', () => {
    let client: VendureAdminClient;
    const customerIds: string[] = [];
    const collectionIds: string[] = [];

    async function createCustomer(firstName: string, lastName: string) {
        const { createCustomer: created } = await client.gql(
            `mutation ($input: CreateCustomerInput!) { createCustomer(input: $input) { ... on Customer { id } } }`,
            { input: { firstName, lastName, emailAddress: `header-title-${randomUUID()}@test.com` } },
            // The Store names the customer pool
            DEFAULT_STORE_SALES_CHANNEL_TOKEN,
        );
        customerIds.push(created.id);
        return created.id as string;
    }

    async function createCollection(name: string, parentId?: string) {
        const { createCollection: created } = await client.gql(
            `mutation ($input: CreateCollectionInput!) { createCollection(input: $input) { id } }`,
            {
                input: {
                    parentId,
                    filters: [],
                    translations: [
                        { languageCode: 'en', name, slug: `header-title-${randomUUID()}`, description: '' },
                    ],
                },
            },
        );
        // A parent is deleted after its children
        collectionIds.unshift(created.id);
        return created.id as string;
    }

    /** Applies user settings before the Dashboard starts. */
    async function useSettings(page: Page, settings: Record<string, unknown>) {
        await page.addInitScript(
            ([key, json]) => {
                const saved = JSON.parse(localStorage.getItem(key) ?? '{}');
                localStorage.setItem(key, JSON.stringify({ ...saved, ...JSON.parse(json) }));
            },
            [LS_KEY_USER_SETTINGS, JSON.stringify(settings)],
        );
    }

    /** The title is after the trail and keeps room for some words, and no part leaves the window. */
    async function expectReadable(page: Page, width: number) {
        const [left, middle, right] = await Promise.all([
            // The last crumb, which can stick out of the box of the list
            box(trail(page).locator('[data-slot="breadcrumb-item"]').last()),
            box(title(page)),
            box(actions(page)),
        ]);
        expect(left.right).toBeLessThanOrEqual(middle.x);
        expect(middle.width).toBeGreaterThan(MIN_TITLE_WIDTH);
        expect(middle.right).toBeLessThanOrEqual(width);
        expect(right.right).toBeLessThanOrEqual(width);
        // The nav menu crumb keeps its whole label
        const menu = trail(page).locator('[data-swap="in"]');
        expect(await menu.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
        return { middle, right };
    }

    /** The actions are on the row of the title, after it. */
    async function expectActionsBesideTitle(page: Page, width: number) {
        const { middle, right } = await expectReadable(page, width);
        expect(right.y).toBeLessThan(middle.y + middle.height);
        expect(middle.right).toBeLessThanOrEqual(right.x);
    }

    /** The actions do not fit next to the title and are on their own row. */
    async function expectActionsBelowTitle(page: Page, width: number) {
        const { middle, right } = await expectReadable(page, width);
        expect(right.y).toBeGreaterThanOrEqual(middle.y + middle.height);
    }

    test.beforeEach(async ({ page }) => {
        client = new VendureAdminClient(page);
        await client.login();
    });

    test.afterEach(async () => {
        for (const id of customerIds.splice(0)) {
            await client.gql(
                `mutation ($id: ID!) { deleteCustomer(id: $id) { result } }`,
                { id },
                DEFAULT_STORE_SALES_CHANNEL_TOKEN,
            );
        }
        for (const id of collectionIds.splice(0)) {
            await client.gql(`mutation ($id: ID!) { deleteCollection(id: $id) { result } }`, { id });
        }
    });

    test('centers the title on the content area and follows the sidebar', async ({ page }) => {
        const id = await createCollection('Hand tools');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`/collections/${id}`);
        await expect(title(page)).toHaveText('Hand tools');
        await expect(actions(page)).toBeVisible();

        await expect.poll(() => offCenter(page)).toBeLessThan(1);
        const expanded = await box(title(page));
        await expect(trail(page)).not.toContainText('Hand tools');
        await expect(header(page).locator('[aria-current="page"]')).toHaveCount(1);

        // One line and one text style with the crumbs of the trail
        const parent = trail(page).getByRole('button');
        const style = (locator: Locator) =>
            locator.evaluate(element => {
                const { fontSize, lineHeight } = getComputedStyle(element);
                return { fontSize, lineHeight };
            });
        expect((await style(title(page))).fontSize).toBe((await style(parent)).fontSize);
        const parentText = await box(parent.locator('[data-swap="in"]'));
        expect(
            Math.abs(parentText.y + parentText.height / 2 - expanded.y - expanded.height / 2),
        ).toBeLessThan(1);

        await saveScreenshot(page, 'detail');
        await page.locator('[data-sidebar="trigger"]').first().click();
        await expect(page.locator('[data-slot="sidebar"]')).toHaveAttribute('data-state', 'collapsed');
        await expect.poll(async () => (await box(title(page))).x).toBeLessThan(expanded.x - 50);
        await expect.poll(() => offCenter(page)).toBeLessThan(1);
        await saveScreenshot(page, 'collapsed');
    });

    test('centers the title in a right-to-left language', async ({ page }) => {
        const id = await createCollection('Hand tools');
        await useSettings(page, { displayLanguage: 'ar' });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`/collections/${id}`);
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
        await expect(title(page)).toHaveText('Hand tools');
        await expect(actions(page)).toBeVisible();

        await expect.poll(() => offCenter(page)).toBeLessThan(1);
        expect((await box(trail(page))).x).toBeGreaterThan((await box(title(page))).right);
        await saveScreenshot(page, 'rtl');
    });

    test('truncates a long title and never overlaps the trail or the actions', async ({ page }) => {
        const id = await createCustomer(LONG_NAME, 'Ltd');
        await page.goto(`/customers/${id}`);
        await expect(title(page)).toContainText(LONG_NAME);
        await expect(actions(page)).toBeVisible();

        for (const width of [1440, 1160]) {
            await page.setViewportSize({ width, height: 900 });
            await expectActionsBesideTitle(page, width);
            await saveScreenshot(page, `long-${width}`);
        }
        await page.setViewportSize({ width: 1024, height: 900 });
        await expectActionsBelowTitle(page, 1024);
        await saveScreenshot(page, 'long-1024');
    });

    test('shortens a long trail before it hides the title, in dev mode', async ({ page }) => {
        const parentId = await createCollection(LONG_NAME);
        const id = await createCollection('Power tools and accessories', parentId);
        await useSettings(page, { devMode: true });
        await page.goto(`/collections/${id}`);
        await expect(title(page)).toHaveText('Power tools and accessories');
        await expect(trail(page)).toContainText(LONG_NAME);
        await expect(actions(page)).toBeVisible();

        for (const width of [1440, 1160, 1024]) {
            await page.setViewportSize({ width, height: 900 });
            await expectActionsBesideTitle(page, width);
            await saveScreenshot(page, `trail-${width}`);
        }
        await page.setViewportSize({ width: 768, height: 900 });
        await expectActionsBelowTitle(page, 768);
        await saveScreenshot(page, 'trail-768');
    });

    test('keeps the title in the trail on a phone and on a list page', async ({ page }) => {
        const id = await createCustomer(LONG_NAME, 'Ltd');
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(`/customers/${id}`);
        await expect(title(page)).toContainText(LONG_NAME);
        const [parent, text] = await Promise.all([box(trail(page)), box(title(page))]);
        // The title follows the separator, on the same row
        expect(text.x - parent.right).toBeLessThan(12);
        expect(text.right).toBeLessThanOrEqual(390);
        expect(Math.abs(text.y + text.height / 2 - parent.y - parent.height / 2)).toBeLessThan(1);
        await saveScreenshot(page, 'phone');

        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto('/customers');
        await expect(trail(page).locator('[aria-current="page"]')).toContainText('Customers');
        await expect(title(page)).toHaveCount(0);
        await saveScreenshot(page, 'list');
    });
});
