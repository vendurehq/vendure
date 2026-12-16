import { type Locator, type Page, expect, test } from '@playwright/test';

import { VendureAdminClient } from '../../utils/vendure-admin-client.js';

const SENTENCE = 'Enough plain words to fill a number of lines on every screen. ';
const DESCRIPTION = `<p>${SENTENCE.repeat(12).trim()}</p>`;
/** Higher than the editor, so the editor scrolls it. Every word is wide enough to drag over. */
const LONG_DESCRIPTION = `<p>${'Enough plain words that fill several lines across every screen. '.repeat(80).trim()}</p>`;
/** Wider than the editor at every size, so its box scrolls sideways */
const WIDE_TABLE = `<table><tbody><tr>${'<td><p>Uncommonlylongcellword</p></td>'.repeat(12)}</tr></tbody></table><p>${SENTENCE}</p>`;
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

const SELECTIONS = {
    all: { from: 'all', to: 'all' },
    /** From the first character to the last, forwards, as a drag from the start would select */
    long: { from: 1, to: -1 },
    lastWord: { from: -8, to: -1 },
    /** From the last character back to the first */
    reverse: { from: -1, to: 1 },
    caretAtEnd: { from: -1, to: -1 },
    firstWord: { from: 1, to: 7 },
    /** The text of the last table cell */
    lastCell: { from: 'lastCell', to: 'lastCell' },
} as const;

/**
 * Puts the toolbar in view and the end of the editor below the window, then selects. A negative
 * position counts from the end of the document.
 */
async function selectBelowToolbar(content: Locator, selection: keyof typeof SELECTIONS) {
    await content.evaluate((element: any, { from, to }) => {
        const scroller = (node: Element): Element =>
            node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)
                ? node
                : scroller(node.parentElement ?? document.documentElement);
        const top = element.getBoundingClientRect().top;
        const parent = element.closest('[data-testid="rich-text-editor"]').parentElement;
        scroller(parent).scrollTop += top - 180;
        const chain = element.editor.chain().focus(null, { scrollIntoView: false });
        const { doc } = element.editor.state;
        if (from === 'all') {
            chain.selectAll().run();
        } else if (from === 'lastCell') {
            let cell = 0;
            doc.descendants((node: any, pos: number) => {
                if (node.type.name === 'tableCell') cell = pos;
            });
            // Inside the cell and its paragraph
            chain.setTextSelection({ from: cell + 2, to: cell + doc.nodeAt(cell).nodeSize - 2 }).run();
        } else {
            const at = (position: number) => (position < 0 ? doc.content.size + position : position);
            chain.setTextSelection({ from: at(from), to: at(to as number) }).run();
        }
    }, SELECTIONS[selection]);
    // Tiptap focuses one frame later
    await expect(content).toBeFocused();
}

type ViewState = {
    scrolls: number[];
    anchor: number;
    head: number;
    marks: string[];
    selectionInView: boolean;
    headInView: boolean;
};

/**
 * The scroll position of the editor content and of every box around it and in it, the selection
 * and its marks, and whether its text and its head are in view: in the window below the page
 * header, and inside the boxes that scroll. It also records the same one frame after the editor
 * next gets the focus back, as Tiptap's delayed focus scrolls then: `stateAfterFocus` reads that.
 */
function watchView(content: Locator): Promise<ViewState> {
    return content.evaluate((element: any) => {
        const measure = () => {
            const { view, state } = element.editor;
            const { anchor, head, from, to } = state.selection;
            const start = view.domAtPos(from);
            const end = view.domAtPos(to);
            const range = document.createRange();
            range.setStart(start.node, start.offset);
            range.setEnd(end.node, end.offset);
            const box = element.getBoundingClientRect();
            const header = document.querySelector('[data-slot="app-shell-header"]')!.getBoundingClientRect();
            const visible = {
                left: Math.max(box.left, 0),
                right: Math.min(box.right, innerWidth),
                top: Math.max(box.top, header.bottom, 0),
                bottom: Math.min(box.bottom, innerHeight),
            };
            const scrolls: number[] = [];
            for (const node of [...element.querySelectorAll('.tableWrapper')]) {
                scrolls.push(Math.round(node.scrollLeft));
            }
            for (let node: Element | null = element; node; node = node.parentElement) {
                scrolls.push(Math.round(node.scrollTop), Math.round(node.scrollLeft));
            }
            for (let node: Node | null = range.commonAncestorContainer; node && node !== element;) {
                if (node instanceof Element && getComputedStyle(node).overflowX !== 'visible') {
                    const clip = node.getBoundingClientRect();
                    visible.left = Math.max(visible.left, clip.left);
                    visible.right = Math.min(visible.right, clip.right);
                }
                node = node.parentNode;
            }
            const inView = (rect: { left: number; right: number; top: number; bottom: number }) =>
                Math.min(rect.right, visible.right) >= Math.max(rect.left, visible.left) &&
                Math.min(rect.bottom, visible.bottom) > Math.max(rect.top, visible.top);
            return {
                scrolls,
                anchor,
                head,
                marks: ['bold', 'italic', 'underline', 'strike', 'code'].filter(mark =>
                    element.editor.isActive(mark),
                ),
                selectionInView:
                    from !== to && [...range.getClientRects()].some(rect => rect.width > 0 && inView(rect)),
                headInView: inView(view.coordsAtPos(head)),
            };
        };
        // Only a focus after the editor lost it, and `null` when it never comes back
        element.afterFocus = new Promise(resolve => {
            const timer = setTimeout(() => resolve(null), 3_000);
            const refocus = () =>
                requestAnimationFrame(() => {
                    clearTimeout(timer);
                    resolve(measure());
                });
            element.addEventListener(
                'blur',
                () => element.addEventListener('focus', refocus, { once: true }),
                {
                    once: true,
                },
            );
        });
        return measure();
    });
}

async function stateAfterFocus(content: Locator): Promise<ViewState> {
    const state = await content.evaluate((element: any) => element.afterFocus);
    expect(state, 'the editor gets the focus back after the click').not.toBeNull();
    return state;
}

/**
 * The scroll positions that `watchView` reads, in the same order, once in each of the next
 * `frames` frames. Every frame is kept, so a change that comes and goes still shows.
 */
function scrollsInNextFrames(content: Locator, frames: number): Promise<number[][]> {
    return content.evaluate(
        (element: Element, frames) =>
            new Promise<number[][]>(resolve => {
                const read = () => {
                    const scrolls: number[] = [];
                    for (const node of [...element.querySelectorAll('.tableWrapper')]) {
                        scrolls.push(Math.round(node.scrollLeft));
                    }
                    for (let node: Element | null = element; node; node = node.parentElement) {
                        scrolls.push(Math.round(node.scrollTop), Math.round(node.scrollLeft));
                    }
                    return scrolls;
                };
                const seen: number[][] = [];
                const next = () => {
                    seen.push(read());
                    if (seen.length < frames) requestAnimationFrame(next);
                    else resolve(seen);
                };
                requestAnimationFrame(next);
            }),
        frames,
    );
}

/** The toolbar's own button, not the one of the selection menu. */
function toolbarButton(page: Page, editor: Locator, name: string) {
    return editor
        .getByRole('button', { name, exact: true })
        .and(page.locator(':not([data-testid="selection-bubble-menu"] *)'));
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
        await selectBelowToolbar(content, 'all');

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

const MARKS = [
    { mark: 'bold', label: 'Bold' },
    { mark: 'italic', label: 'Italic' },
    { mark: 'underline', label: 'Underline' },
    { mark: 'strike', label: 'Strikethrough' },
    { mark: 'code', label: 'Inline code' },
] as const;

type Toolbar = 'selection menu' | 'toolbar';

/** Clicks a mark in the selection menu, or in the toolbar or its overflow menu. */
async function clickMark(page: Page, editor: Locator, from: Toolbar, label: string) {
    if (from === 'selection menu') {
        await page
            .getByTestId('selection-bubble-menu')
            .getByRole('button', { name: label, exact: true })
            .click();
        return;
    }
    const button = toolbarButton(page, editor, label);
    if (await button.count()) {
        await button.click();
        return;
    }
    await editor.getByRole('button', { name: 'More formatting options' }).click();
    // The name ends with the shortcut
    await page.getByRole('menuitemcheckbox', { name: label }).click();
}

// OSS-1994: formatting a selection that is in view keeps the view, as the keyboard shortcut does
test.describe('Rich text formatting of a selection', () => {
    for (const { width, height } of [
        { width: 1440, height: 400 },
        { width: 390, height: 420 },
    ]) {
        for (const from of ['selection menu', 'toolbar'] as const) {
            test(`keeps a long selection in view for every mark in the ${from} at ${width}x${height}`, async ({
                page,
            }) => {
                await page.setViewportSize({ width, height });
                const { editor, content, menu } = await openEditor(page, LONG_DESCRIPTION);
                await selectBelowToolbar(content, 'long');
                await expect(menu).toBeVisible();

                for (const { mark, label } of MARKS) {
                    const before = await watchView(content);
                    expect(before.anchor, 'a forward selection').toBeLessThan(before.head);
                    expect(before.selectionInView, 'selected text is in view').toBe(true);
                    expect(before.headInView, 'the end of the selection is out of view').toBe(false);
                    await clickMark(page, editor, from, label);

                    const after = await stateAfterFocus(content);
                    expect(after, label).toEqual({ ...before, marks: expect.arrayContaining([mark]) });
                    await expect(content).toBeFocused();
                }

                for (let step = 0; step < MARKS.length; step++) {
                    await page.keyboard.press('ControlOrMeta+z');
                }
                await expect
                    .poll(() => content.evaluate((element: any) => element.editor.getHTML()))
                    .toBe(LONG_DESCRIPTION);
            });
        }

        // OSS-2022: a few frames after the editor gets the focus back, Inline code used to make the
        // page scroll anchoring move the editor and the page by a pixel or two
        for (const from of ['selection menu', 'toolbar'] as const) {
            test(`keeps the page still after Inline code in the ${from} at ${width}x${height}`, async ({
                page,
            }) => {
                await page.setViewportSize({ width, height });
                const { editor, content, menu } = await openEditor(page, LONG_DESCRIPTION);
                await selectBelowToolbar(content, 'long');
                await expect(menu).toBeVisible();

                const before = await watchView(content);
                expect(before.anchor, 'a forward selection').toBeLessThan(before.head);
                expect(before.selectionInView, 'selected text is in view').toBe(true);
                expect(before.headInView, 'the end of the selection is out of view').toBe(false);
                await clickMark(page, editor, from, 'Inline code');

                const after = await stateAfterFocus(content);
                expect(after, 'Inline code').toEqual({ ...before, marks: expect.arrayContaining(['code']) });
                await expect(content).toBeFocused();
                const frames = 10;
                expect(
                    await scrollsInNextFrames(content, frames),
                    'the scroll positions in each later frame',
                ).toEqual(Array.from({ length: frames }, () => before.scrolls));

                await page.keyboard.press('ControlOrMeta+z');
                await expect
                    .poll(() => content.evaluate((element: any) => element.editor.getHTML()))
                    .toBe(LONG_DESCRIPTION);
            });
        }

        for (const { name, selection, apply } of [
            {
                name: 'a select-all by keyboard, with the toolbar',
                selection: 'firstWord',
                apply: 'select all',
            },
            { name: 'a backward selection, with the selection menu', selection: 'reverse', apply: 'menu' },
            { name: 'a short selection, with the selection menu', selection: 'firstWord', apply: 'menu' },
            { name: 'a long selection, with the shortcut', selection: 'long', apply: 'shortcut' },
        ] as const) {
            test(`keeps the view for Bold on ${name} at ${width}x${height}`, async ({ page }) => {
                await page.setViewportSize({ width, height });
                const { editor, content } = await openEditor(page, LONG_DESCRIPTION);
                await selectBelowToolbar(content, selection);
                if (apply === 'select all') {
                    await page.keyboard.press('ControlOrMeta+a');
                }

                const before = await watchView(content);
                expect(before.selectionInView, 'selected text is in view').toBe(true);
                if (apply === 'shortcut') {
                    await page.keyboard.press('ControlOrMeta+b');
                    await expect.poll(async () => (await watchView(content)).marks).toEqual(['bold']);
                    expect(await watchView(content)).toEqual({ ...before, marks: ['bold'] });
                } else {
                    await clickMark(page, editor, apply === 'menu' ? 'selection menu' : 'toolbar', 'Bold');
                    expect(await stateAfterFocus(content)).toEqual({ ...before, marks: ['bold'] });
                }
                if (selection === 'reverse') {
                    expect(before.anchor).toBeGreaterThan(before.head);
                }
                if (apply === 'select all') {
                    const size = await content.evaluate(
                        (element: any) => element.editor.state.doc.content.size,
                    );
                    expect([before.anchor, before.head]).toEqual([0, size]);
                }
                await expect(content).toBeFocused();
            });
        }

        for (const { name, description, selection } of [
            { name: 'a selected word below the view', description: LONG_DESCRIPTION, selection: 'lastWord' },
            { name: 'a caret below the view', description: LONG_DESCRIPTION, selection: 'caretAtEnd' },
            {
                name: 'a selection when no text is in view',
                description: LONG_DESCRIPTION,
                selection: 'firstWord',
            },
            { name: 'a table cell scrolled out sideways', description: WIDE_TABLE, selection: 'lastCell' },
        ] as const) {
            test(`still brings ${name} into view for Bold in the toolbar at ${width}x${height}`, async ({
                page,
            }) => {
                await page.setViewportSize({ width, height });
                const { editor, content } = await openEditor(page, description);
                await selectBelowToolbar(content, selection);
                if (name === 'a selection when no text is in view') {
                    // The page at its top, and a window that ends where the text starts, below the toolbar
                    const top = await content.evaluate(element => {
                        for (let node = element.parentElement; node; node = node.parentElement)
                            node.scrollTop = 0;
                        return Math.floor(element.getBoundingClientRect().top);
                    });
                    await page.setViewportSize({ width, height: top });
                    await expect
                        .poll(() =>
                            content.evaluate(element => element.getBoundingClientRect().top >= innerHeight),
                        )
                        .toBe(true);
                    await expect(toolbarButton(page, editor, 'Bold')).toBeInViewport({ ratio: 1 });
                }
                await content.evaluate(element => {
                    for (const table of element.querySelectorAll('.tableWrapper')) table.scrollLeft = 0;
                });

                const before = await watchView(content);
                expect(before.selectionInView || before.headInView, 'out of view').toBe(false);
                await toolbarButton(page, editor, 'Bold').click();

                const after = await stateAfterFocus(content);
                expect(after.scrolls).not.toEqual(before.scrolls);
                expect(after).toMatchObject({
                    anchor: before.anchor,
                    head: before.head,
                    marks: ['bold'],
                    headInView: true,
                    selectionInView: selection !== 'caretAtEnd',
                });
                await expect(content).toBeFocused();
            });
        }
    }
});
