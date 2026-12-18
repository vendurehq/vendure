import { type Locator, type Page, expect, test } from '@playwright/test';

import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

const TEXT = 'Soft cotton shirt.';
// The default `updateDelay` of the Tiptap bubble menu, which the selection toolbar uses
const MENU_UPDATE_DELAY = 250;
const MENU_WATCH_TIME = 3 * MENU_UPDATE_DELAY;
let productId: string | undefined;

/** Opens a product with images and types three paragraphs into its description, which is not saved. */
async function openDescription(page: Page) {
    const client = new VendureAdminClient(page);
    await client.login();
    const { assets } = await client.gql(`query { assets(options: { take: 3 }) { items { id } } }`);
    const assetIds = assets.items.map((asset: { id: string }) => asset.id);
    expect(assetIds.length).toBeGreaterThan(1);
    const { createProduct } = await client.gql(
        `mutation ($input: CreateProductInput!) { createProduct(input: $input) { id } }`,
        {
            input: {
                featuredAssetId: assetIds[0],
                assetIds,
                translations: [
                    {
                        languageCode: 'en',
                        name: 'Link form',
                        slug: `link-form-${Date.now()}`,
                        description: '',
                    },
                ],
            },
        },
    );
    productId = createProduct.id;
    await page.goto(`/products/${productId}`);
    const editor = page.getByTestId('rich-text-editor').first().locator('.ProseMirror');
    await editor.click();
    await page.keyboard.type('Sizes S to XL.\nWash at 30 degrees.\n' + TEXT);
    return editor;
}

async function selectLastParagraph(page: Page, editor: Locator) {
    // A triple click on text that is already selected clears the selection
    await editor.locator('p').first().click();
    await editor.locator('p').last().click({ clickCount: 3 });
    await expect.poll(() => page.evaluate(() => getSelection()?.toString().trim())).toBe(TEXT);
}

async function openLinkFormFromOverflowMenu(page: Page) {
    await page.getByRole('button', { name: 'More formatting options' }).click();
    await page.getByRole('menuitem', { name: 'Link', exact: true }).click();
    await expect(page.getByLabel('Link URL')).toBeVisible();
}

/** The share of sampled points at which a click lands on the control, and not on something above it. */
function uncoveredShare(control: Locator) {
    return control.evaluate(element => {
        const { left, top, width, height } = element.getBoundingClientRect();
        const steps = [0.1, 0.3, 0.5, 0.7, 0.9];
        const points = steps.flatMap(x => steps.map(y => [left + width * x, top + height * y]));
        return (
            points.filter(([x, y]) => element.contains(document.elementFromPoint(x, y))).length /
            points.length
        );
    });
}

/** Whether one of the bubble menus shows in any frame of `MENU_WATCH_TIME`. */
function bubbleMenuShows(page: Page) {
    return page.evaluate(
        watchTime =>
            new Promise<boolean>(resolve => {
                const start = performance.now();
                const check = () => {
                    const menus = document.querySelectorAll(
                        '[data-testid="selection-bubble-menu"], [data-testid="link-bubble-menu"]',
                    );
                    if ([...menus].some(menu => getComputedStyle(menu).visibility === 'visible')) {
                        resolve(true);
                    } else if (performance.now() - start > watchTime) {
                        resolve(false);
                    } else {
                        requestAnimationFrame(check);
                    }
                };
                check();
            }),
        MENU_WATCH_TIME,
    );
}

// OSS-1924
test.describe('Rich text link form', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test.afterEach(async ({ page }) => {
        // Not set when the test failed before it created the product
        if (!productId) {
            return;
        }
        const id = productId;
        productId = undefined;
        const client = new VendureAdminClient(page);
        await client.login();
        await client.gql(`mutation ($id: ID!) { deleteProduct(id: $id) { result } }`, { id });
    });

    test('opens above the assets with the focus in the URL field', async ({ page }) => {
        const editor = await openDescription(page);
        await selectLastParagraph(page, editor);
        await openLinkFormFromOverflowMenu(page);

        for (const control of [
            page.getByLabel('Link URL'),
            page.getByRole('switch', { name: 'Open in new tab' }),
            page.getByRole('button', { name: 'Cancel' }),
            page.getByRole('button', { name: 'Apply' }),
        ]) {
            await expect.poll(() => uncoveredShare(control)).toBe(1);
        }
        await expect(page.getByLabel('Link URL')).toBeFocused();

        await page.keyboard.type('example.com/care');
        await expect(page.getByLabel('Link URL')).toHaveValue('example.com/care');
        await page.getByRole('button', { name: 'Apply' }).click();

        await expect(editor.locator('a')).toHaveCount(1);
        await expect(editor.locator('a')).toHaveText(TEXT);
        await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.com/care');
        await expect(editor).toBeFocused();
    });

    test('keeps Tab inside, and Escape and Cancel restore the selection', async ({ page }) => {
        const editor = await openDescription(page);
        await selectLastParagraph(page, editor);
        const content = await editor.innerHTML();

        for (const close of [
            () => page.keyboard.press('Escape'),
            () => page.getByRole('button', { name: 'Cancel' }).click(),
        ]) {
            await openLinkFormFromOverflowMenu(page);
            await expect(page.getByLabel('Link URL')).toBeFocused();
            await page.keyboard.type('example.com');
            // URL, new tab switch, Cancel, Apply, and back to the URL
            for (let i = 0; i < 4; i++) {
                await page.keyboard.press('Tab');
            }
            await expect(page.getByLabel('Link URL')).toBeFocused();

            await close();
            await expect(page.getByLabel('Link URL')).toHaveCount(0);
            await expect(editor).toBeFocused();
            await expect.poll(() => page.evaluate(() => getSelection()?.toString().trim())).toBe(TEXT);
            expect(await editor.innerHTML()).toBe(content);
        }
    });

    test('follows the selected text when the page scrolls', async ({ page }) => {
        const editor = await openDescription(page);
        await selectLastParagraph(page, editor);
        await openLinkFormFromOverflowMenu(page);

        // The form scales in, so its place is only final after the animation
        await page.getByLabel('Link URL').evaluate(element =>
            Promise.all(
                element
                    .closest('[data-slot="popover-content"]')
                    ?.getAnimations()
                    .map(animation => animation.finished) ?? [],
            ),
        );
        const gap = async () => {
            const form = await page.getByLabel('Link URL').boundingBox();
            const text = await editor.locator('p').last().boundingBox();
            return Math.round(form!.y - text!.y);
        };
        await expect(page.getByLabel('Link URL')).toBeFocused();
        const before = await gap();
        const scrolled = await page.locator('[data-slot="app-shell-main"]').evaluate(element => {
            element.scrollBy(0, 80);
            return element.scrollTop;
        });
        expect(scrolled).toBeGreaterThan(0);
        await expect.poll(gap).toBe(before);
    });

    test('leaves no menu behind after a click outside', async ({ page }) => {
        const editor = await openDescription(page);
        const productName = page.getByLabel('Product name');
        const url = page.getByLabel('Link URL');
        const toolbar = page.getByTestId('selection-bubble-menu');
        const preview = page.getByTestId('link-bubble-menu');
        await selectLastParagraph(page, editor);
        const content = await editor.innerHTML();

        // From the selection toolbar
        await toolbar.getByRole('button', { name: 'Link', exact: true }).click();
        await expect(url).toBeFocused();
        expect(await bubbleMenuShows(page)).toBe(false);
        await productName.click();
        expect(await bubbleMenuShows(page)).toBe(false);
        await expect(url).toHaveCount(0);
        await expect(productName).toBeFocused();
        expect(await editor.innerHTML()).toBe(content);

        // From the preview of an existing link
        await selectLastParagraph(page, editor);
        await toolbar.getByRole('button', { name: 'Link', exact: true }).click();
        await expect(url).toBeFocused();
        await page.keyboard.type('example.com');
        await page.keyboard.press('Enter');
        await preview.getByRole('button', { name: 'Edit link' }).click();
        await expect(url).toBeFocused();
        await expect(url).toHaveValue('https://example.com');
        await productName.click();
        expect(await bubbleMenuShows(page)).toBe(false);
        await expect(url).toHaveCount(0);
        await expect(productName).toBeFocused();
        await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.com');
    });

    test('gives the selection and the toolbar back when it closes', async ({ page }) => {
        const editor = await openDescription(page);
        await selectLastParagraph(page, editor);
        const toolbar = page.getByTestId('selection-bubble-menu');
        const link = toolbar.getByRole('button', { name: 'Link', exact: true });

        for (const [open, close] of [
            [() => link.click(), () => page.getByRole('button', { name: 'Cancel' }).click()],
            [() => link.press('Enter'), () => page.keyboard.press('Escape')],
        ]) {
            await open();
            await expect(page.getByLabel('Link URL')).toBeFocused();
            await expect(toolbar).toBeHidden();
            await close();
            await expect(editor).toBeFocused();
            await expect.poll(() => page.evaluate(() => getSelection()?.toString().trim())).toBe(TEXT);
            await expect(toolbar).toBeVisible();
        }
    });
});
