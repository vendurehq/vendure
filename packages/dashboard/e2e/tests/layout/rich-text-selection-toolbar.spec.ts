import { type Locator, type Page, expect, test } from '@playwright/test';

import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

const SENTENCE = 'Enough plain words to fill a number of lines on every screen. ';
const DESCRIPTION = `<p>${SENTENCE.repeat(12).trim()}</p>`;
/** Higher than the editor, so the editor scrolls it. Every word is wide enough to drag over. */
const LONG_DESCRIPTION = `<p>${'Enough plain words that fill several lines across every screen. '.repeat(80).trim()}</p>`;
const TABLE = `<table><tbody>${'<tr><td><p>One</p></td><td><p>Two</p></td><td><p>Three</p></td></tr>'.repeat(3)}</tbody></table>`;

/** Opens a product and gives it a description, which is not saved. */
async function openEditor(page: Page, description = DESCRIPTION) {
    const client = new VendureAdminClient(page);
    await client.login();
    const { products } = await client.gql(`query { products(options: { take: 1 }) { items { id } } }`);
    await page.goto(`/products/${products.items[0].id}`);
    const editor = page.getByTestId('rich-text-editor').first();
    const content = editor.locator('.ProseMirror');
    await content.evaluate(
        (element: any, html) => element.editor.commands.setContent(html, { emitUpdate: false }),
        description,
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

/** Scrolls the page until the top of the editor content is at a height in the window. */
async function scrollEditorTop(content: Locator, top: number) {
    await content.evaluate((element, y) => {
        element.closest('[data-slot="app-shell-main"]')!.scrollTop += element.getBoundingClientRect().top - y;
    }, top);
    await expect
        .poll(() => content.evaluate(element => Math.round(element.getBoundingClientRect().top)))
        .toBe(top);
}

/** Turns the wheel over the left edge of the text, or just left of the editor, over the page. */
async function wheel(page: Page, content: Locator, over: 'editor' | 'page', distance: number) {
    const point = await content.evaluate((element, target) => {
        const text = element.getBoundingClientRect();
        const main = element.closest('[data-slot="app-shell-main"]')!.getBoundingClientRect();
        const top = Math.max(text.top, main.top);
        const bottom = Math.min(text.bottom, main.bottom);
        return { x: text.left + (target === 'editor' ? 4 : -8), y: (top + bottom) / 2 };
    }, over);
    const scrollTop = () =>
        content.evaluate(
            (element, target) =>
                (target === 'editor' ? element : element.closest('[data-slot="app-shell-main"]')!).scrollTop,
            over,
        );
    const before = await scrollTop();
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, distance);
    await expect.poll(scrollTop).toBe(before + distance);
}

/** The space between the menu and the selected text below it. */
function gapAboveSelection(content: Locator) {
    return content.evaluate(() => {
        const menu = document.querySelector('[data-testid="selection-bubble-menu"]')!.getBoundingClientRect();
        return Math.round(getSelection()!.getRangeAt(0).getBoundingClientRect().top - menu.bottom);
    });
}

/** The menu buttons with nothing over any of their corners. */
function reachableButtons(menu: Locator) {
    return menu.evaluate(element =>
        [...element.querySelectorAll('button')]
            .filter(button => {
                const { left, top, right, bottom } = button.getBoundingClientRect();
                return [left + 4, right - 4].every(x =>
                    [top + 4, bottom - 4].every(y => button.contains(document.elementFromPoint(x, y))),
                );
            })
            .map(button => button.getAttribute('aria-label')),
    );
}

const MENU_BUTTONS = ['Bold', 'Italic', 'Underline', 'Strikethrough', 'Inline code', 'Link'];

/** The innermost box with the URL field and its buttons, so it fits an inline form and a popover. */
function linkForm(page: Page) {
    return page
        .locator('div')
        .filter({ has: page.getByRole('textbox', { name: 'Link URL' }) })
        .filter({ has: page.getByRole('button', { name: 'Cancel' }) })
        .last();
}

/** Tiptap updates the menu 250ms after a change, so a menu that comes back late is in view by then. */
function waitForMenuUpdate(page: Page) {
    return page.waitForTimeout(500);
}

// OSS-1926: the selection menu stays off the editor toolbar and inside the editor's width
test.describe('Rich text selection menu', () => {
    for (const width of [390, 1440]) {
        test(`leaves the toolbar usable for a first-line selection at ${width}px`, async ({ page }) => {
            await page.setViewportSize({ width, height: 900 });
            const { editor, content, menu } = await openEditor(page);
            const moreOptions = editor.getByRole('button', { name: 'More formatting options' });
            await expect(moreOptions, 'the toolbar has more buttons than fit at this width').toBeVisible();
            const word = await dragOverLastWord(page, content, 0);

            await expect(menu).toBeVisible();
            await expect
                .poll(() => menuPlacement(content))
                .toEqual({ side: 'below the selection', coversToolbar: false, besideEditor: false });

            await moreOptions.click({ timeout: 5_000 });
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

    test('opens below the editor when the selection reaches past both ends of its view', async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 1000 });
        const { content, menu } = await openEditor(page, LONG_DESCRIPTION);
        await content.evaluate((element: any) => {
            element.scrollTop = (element.scrollHeight - element.clientHeight) / 2;
            element.editor.chain().focus(null, { scrollIntoView: false }).selectAll().run();
        });

        await expect(menu).toBeVisible();
        const scroll = await content.evaluate(element => ({
            above: element.scrollTop,
            below: element.scrollHeight - element.clientHeight - element.scrollTop,
        }));
        expect(scroll.above, 'text is scrolled out above').toBeGreaterThan(0);
        expect(scroll.below, 'text is scrolled out below').toBeGreaterThan(0);
        await expect
            .poll(() =>
                content.evaluate(element => {
                    const rect = document
                        .querySelector('[data-testid="selection-bubble-menu"]')!
                        .getBoundingClientRect();
                    return Math.round(rect.top - element.getBoundingClientRect().bottom);
                }),
            )
            .toBe(6);
    });

    test('covers the text and not the toolbar when there is no room around the selection', async ({
        page,
    }) => {
        await page.setViewportSize({ width: 1440, height: 400 });
        const { editor, content, menu } = await openEditor(page, LONG_DESCRIPTION);
        await editor.evaluate(element => element.scrollIntoView({ block: 'center' }));
        await content.evaluate((element: any) => {
            // Puts the toolbar in view, and the end of the editor below the window
            const scroller = (node: Element): Element =>
                node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)
                    ? node
                    : scroller(node.parentElement ?? document.documentElement);
            const top = element.getBoundingClientRect().top;
            const parent = element.closest('[data-testid="rich-text-editor"]').parentElement;
            scroller(parent).scrollTop += top - 180;
            element.editor.chain().focus(null, { scrollIntoView: false }).selectAll().run();
        });

        await expect(menu).toBeVisible();
        const box = await content.evaluate(element => {
            const { top, bottom } = element.getBoundingClientRect();
            return { top, bottom, viewport: innerHeight };
        });
        expect(box.top, 'the toolbar is in view').toBeGreaterThan(60);
        expect(box.bottom, 'the editor ends below the window').toBeGreaterThan(box.viewport);
        await expect
            .poll(() => menuPlacement(content))
            .toEqual({ side: 'over the selection', coversToolbar: false, besideEditor: false });
        expect(await menu.evaluate(element => element.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
            box.viewport,
        );
    });

    test('opens below the middle of the selected table cells', async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        const { content, menu } = await openEditor(page, TABLE);
        await content.evaluate((element: any) => {
            const { editor } = element;
            const cells: number[] = [];
            editor.state.doc.descendants((node: any, pos: number) => {
                if (node.type.name === 'tableCell') cells.push(pos);
            });
            editor.chain().focus().setCellSelection({ anchorCell: cells[0], headCell: cells[1] }).run();
        });
        await expect(content.locator('.selectedCell')).toHaveCount(2);

        await expect(menu).toBeVisible();
        await expect
            .poll(() =>
                content.evaluate(element => {
                    const menuBox = document
                        .querySelector('[data-testid="selection-bubble-menu"]')!
                        .getBoundingClientRect();
                    const cells = [...element.querySelectorAll('.selectedCell')].map(cell =>
                        cell.getBoundingClientRect(),
                    );
                    const middle = (cells[0].left + cells[1].right) / 2;
                    return {
                        below: menuBox.top >= cells[0].bottom,
                        offCentre: Math.abs((menuBox.left + menuBox.right) / 2 - middle) > 2,
                    };
                }),
            )
            .toEqual({ below: true, offCentre: false });
    });

    for (const { name, line } of [
        { name: 'first', line: 0 },
        { name: 'later', line: 3 },
    ]) {
        test(`gives way to the link form for a ${name}-line selection`, async ({ page }) => {
            await page.setViewportSize({ width: 1440, height: 900 });
            const { content, menu } = await openEditor(page);
            const word = await dragOverLastWord(page, content, line);
            const link = menu.getByRole('button', { name: 'Link', exact: true });

            for (const [open, close] of [
                [() => link.click(), () => linkForm(page).getByRole('button', { name: 'Cancel' }).click()],
                [() => link.press('Enter'), () => page.keyboard.press('Escape')],
            ]) {
                await open();
                await expect(linkForm(page)).toBeVisible();
                await waitForMenuUpdate(page);
                await expect(menu).toBeHidden();

                await close();
                await expect(linkForm(page)).toBeHidden();
                await expect(menu).toBeVisible();
                expect(await selectedText(content)).toBe(word);
            }

            // By label, as an open popover hides the rest of the page from roles
            const productName = page.getByLabel('Product name');
            await link.click();
            await expect(linkForm(page)).toBeVisible();
            await productName.click();
            await expect(linkForm(page)).toBeHidden();
            await waitForMenuUpdate(page);
            await expect(menu).toBeHidden();
            await expect(productName).toBeFocused();
        });
    }

    // OSS-1932: the menu follows the selection, below the page header
    for (const width of [390, 1440]) {
        test(`follows the selection while the editor and the page scroll at ${width}px`, async ({ page }) => {
            await page.setViewportSize({ width, height: 900 });
            const { content, menu } = await openEditor(page, LONG_DESCRIPTION);
            await scrollEditorTop(content, 230);
            const word = await dragOverLastWord(page, content, 8);
            await expect(menu).toBeVisible();
            await expect.poll(() => gapAboveSelection(content)).toBe(6);

            for (const over of ['editor', 'page'] as const) {
                await wheel(page, content, over, 60);
                await expect.poll(() => gapAboveSelection(content), `after a scroll of the ${over}`).toBe(6);
            }
            expect(await reachableButtons(menu)).toEqual(MENU_BUTTONS);
            expect(await selectedText(content)).toBe(word);
            expect(await content.evaluate((element: any) => element.editor.getHTML())).toBe(LONG_DESCRIPTION);
            await expect(content).toBeFocused();
        });
    }

    for (const { width, height } of [
        { width: 390, height: 900 },
        { width: 1440, height: 900 },
        { width: 390, height: 420 },
    ]) {
        // At 390px `openEditor` also scrolls the frame around the page, which moves the page under its header
        test(`opens below the page header at ${width}x${height}`, async ({ page }) => {
            await page.setViewportSize({ width, height });
            const { content, menu } = await openEditor(page, LONG_DESCRIPTION);
            const headerBottom = await page
                .locator('[data-slot="app-shell-header"]')
                .evaluate(element => element.getBoundingClientRect().bottom);
            // The toolbar is above the window, and the third line is the first one below the header
            await scrollEditorTop(content, Math.round(headerBottom) - 52);
            await dragOverLastWord(page, content, 2);

            await expect(menu).toBeVisible();
            await expect.poll(() => reachableButtons(menu)).toEqual(MENU_BUTTONS);
            expect((await menuPlacement(content)).side).toBe('below the selection');
            await menu.getByRole('button', { name: 'Bold', exact: true }).click({ timeout: 5_000 });
            expect(await content.evaluate((element: any) => element.editor.isActive('bold'))).toBe(true);
        });
    }

    for (const over of ['editor', 'page'] as const) {
        test(`hides while a scroll of the ${over} takes the selection out of view`, async ({ page }) => {
            await page.setViewportSize({ width: 390, height: 900 });
            const { content, menu } = await openEditor(page, LONG_DESCRIPTION);
            await scrollEditorTop(content, 230);
            const word = await dragOverLastWord(page, content, 8);
            await expect(menu).toBeVisible();

            await wheel(page, content, over, 400);
            await expect(menu).toBeHidden();
            expect(await selectedText(content)).toBe(word);
            await expect(content).toBeFocused();

            await wheel(page, content, over, -400);
            await expect(menu).toBeVisible();
            await expect.poll(() => gapAboveSelection(content)).toBe(6);
            expect(await selectedText(content)).toBe(word);
        });
    }

    test('returns the focus to the editor when a focused button scrolls out of view', async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        const { content, menu } = await openEditor(page, LONG_DESCRIPTION);
        await scrollEditorTop(content, 230);
        const word = await dragOverLastWord(page, content, 8);
        await menu.getByRole('button', { name: 'Bold', exact: true }).focus();

        await wheel(page, content, 'editor', 400);
        await expect(menu).toBeHidden();
        await expect(content).toBeFocused();
        expect(await selectedText(content)).toBe(word);
    });

    for (const by of ['click', 'Tab'] as const) {
        test(`stays away after the focus leaves a menu button by ${by}`, async ({ page }) => {
            await page.setViewportSize({ width: 1440, height: 900 });
            const { content, menu } = await openEditor(page, LONG_DESCRIPTION);
            await scrollEditorTop(content, 230);
            const word = await dragOverLastWord(page, content, 8);
            const buttons = menu.getByRole('button');
            await buttons.first().focus();
            for (let index = 1; index < MENU_BUTTONS.length; index++) {
                await page.keyboard.press('Tab');
                await expect(buttons.nth(index)).toBeFocused();
            }
            await expect(menu).toBeVisible();

            if (by === 'click') {
                await page.getByLabel('Product name').click();
            } else {
                await page.keyboard.press('Tab');
            }
            await expect(menu).toHaveCount(0);
            const focused = await page.evaluateHandle(() => document.activeElement);
            expect(await content.evaluate((element, other) => element.contains(other), focused)).toBe(false);

            // Out of view and back
            await wheel(page, content, 'editor', 400);
            await wheel(page, content, 'editor', -400);
            await waitForMenuUpdate(page);
            await expect(menu).toHaveCount(0);
            expect(await focused.evaluate(element => element === document.activeElement)).toBe(true);
            expect(await selectedText(content)).toBe(word);
            expect(await content.evaluate((element: any) => element.editor.getHTML())).toBe(LONG_DESCRIPTION);

            await content.evaluate((element: HTMLElement) => element.focus({ preventScroll: true }));
            await expect(menu).toBeVisible();
            await expect.poll(() => gapAboveSelection(content)).toBe(6);
            expect(await selectedText(content)).toBe(word);
        });
    }

    test('goes away with the page after a scroll', async ({ page }) => {
        const errors: Error[] = [];
        page.on('pageerror', error => errors.push(error));
        await page.setViewportSize({ width: 1440, height: 900 });
        const { content, menu } = await openEditor(page, LONG_DESCRIPTION);
        for (let visit = 0; visit < 2; visit++) {
            await scrollEditorTop(content, 230);
            await content.evaluate((element: any, html) => {
                element.editor.commands.setContent(html, { emitUpdate: false });
            }, LONG_DESCRIPTION);
            await dragOverLastWord(page, content, 8);
            await expect(menu).toBeVisible();
            await wheel(page, content, 'editor', 60);
            await page.getByRole('link', { name: 'Products', exact: true }).first().click();
            await expect(content).toHaveCount(0);
            await waitForMenuUpdate(page);
            await expect(menu).toHaveCount(0);
            await page.goBack();
            await expect(content).toBeVisible();
        }
        expect(errors).toEqual([]);
    });
});
