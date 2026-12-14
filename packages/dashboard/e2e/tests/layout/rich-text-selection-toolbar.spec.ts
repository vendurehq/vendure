import { type Locator, type Page, expect, test } from '@playwright/test';

import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

const DESCRIPTION = `<p>${'Enough plain words to fill a number of lines on every screen. '.repeat(12).trim()}</p>`;

/** Opens a product and gives it a description, which is not saved. */
async function openEditor(page: Page) {
    const client = new VendureAdminClient(page);
    await client.login();
    const { products } = await client.gql(`query { products(options: { take: 1 }) { items { id } } }`);
    await page.goto(`/products/${products.items[0].id}`);
    const editor = page.getByTestId('rich-text-editor').first();
    const content = editor.locator('.ProseMirror');
    await content.evaluate(
        (element: any, html) => element.editor.commands.setContent(html, { emitUpdate: false }),
        DESCRIPTION,
    );
    await editor.evaluate(element => element.scrollIntoView({ block: 'center' }));
    return { editor, content, menu: page.getByTestId('selection-bubble-menu') };
}

/** Drags the pointer over the last word of a line, as the browser breaks the lines. */
async function dragOverLastWord(page: Page, content: Locator, line: number) {
    const word = await content.evaluate((element, index) => {
        const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode() as Text;
        const lastWords = new Map<number, { value: string; left: number; right: number; y: number }>();
        for (const match of text.data.matchAll(/\S+/g)) {
            const range = document.createRange();
            range.setStart(text, match.index);
            range.setEnd(text, match.index + match[0].length);
            const { left, right, top, height } = range.getBoundingClientRect();
            lastWords.set(Math.round(top), { value: match[0], left, right, y: top + height / 2 });
        }
        return [...lastWords.values()][index];
    }, line);
    await page.mouse.move(word.left + 0.5, word.y);
    await page.mouse.down();
    await page.mouse.move(word.right - 0.5, word.y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => selectedText(content)).toBe(word.value);
    return word.value;
}

function selectedText(content: Locator) {
    return content.evaluate((element: any) => {
        const { doc, selection } = element.editor.state;
        return doc.textBetween(selection.from, selection.to) as string;
    });
}

/** Where the menu is, compared with the selected text and the box of the editor content. */
function menuPlacement(content: Locator) {
    return content.evaluate(element => {
        const menu = document.querySelector('[data-testid="selection-bubble-menu"]')!.getBoundingClientRect();
        const text = element.getBoundingClientRect();
        const selection = getSelection()!.getRangeAt(0).getBoundingClientRect();
        let side = 'over the selection';
        if (menu.bottom <= selection.top) side = 'above the selection';
        if (menu.top >= selection.bottom) side = 'below the selection';
        return {
            side,
            coversToolbar: menu.top < text.top,
            besideEditor: menu.left < text.left - 1 || menu.right > text.right + 1,
        };
    });
}

// OSS-1926 — the selection menu covered the toolbar for a selection in the first lines
test.describe('Rich text selection menu', () => {
    for (const width of [390, 1440]) {
        test(`leaves the toolbar usable for a first-line selection at ${width}px`, async ({ page }) => {
            await page.setViewportSize({ width, height: 900 });
            const { editor, content, menu } = await openEditor(page);
            const word = await dragOverLastWord(page, content, 0);

            await expect(menu).toBeVisible();
            await expect
                .poll(() => menuPlacement(content))
                .toEqual({ side: 'below the selection', coversToolbar: false, besideEditor: false });

            await editor.getByRole('button', { name: 'More formatting options' }).click({ timeout: 5_000 });
            await expect(page.getByRole('menu')).toBeVisible();
            expect(await selectedText(content)).toBe(word);
            expect(await content.evaluate((element: any) => element.editor.getHTML())).toBe(DESCRIPTION);
        });
    }

    test('stays above a selection with room for it', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 900 });
        const { content, menu } = await openEditor(page);
        await dragOverLastWord(page, content, 4);

        await expect(menu).toBeVisible();
        await expect
            .poll(() => menuPlacement(content))
            .toEqual({ side: 'above the selection', coversToolbar: false, besideEditor: false });
    });

    // The link form opens below the selection too
    test('makes room for the link form and comes back on Cancel', async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        const { content, menu } = await openEditor(page);
        const word = await dragOverLastWord(page, content, 0);

        await menu.getByRole('button', { name: 'Link', exact: true }).click();
        await expect(page.getByRole('textbox', { name: 'Link URL' })).toBeVisible();
        await expect(menu).toBeHidden();

        await page.getByRole('button', { name: 'Cancel' }).click();
        await expect(menu).toBeVisible();
        expect(await selectedText(content)).toBe(word);
    });
});
