import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { TableKit } from '@tiptap/extension-table';
import { CellSelection } from '@tiptap/pm/tables';
import { Editor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SelectionBubbleMenu } from './selection-bubble-menu.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const onRender = vi.fn();

let container: HTMLDivElement;
let root: Root;
let editor: Editor;
let scrollListeners: Set<unknown>;
let otherField: HTMLInputElement;

const RANGE_METHODS = ['getClientRects', 'getBoundingClientRect'] as const;
const rangeMethods = RANGE_METHODS.map(
    name => [name, Object.getOwnPropertyDescriptor(Range.prototype, name)] as const,
);

/** Puts back the methods that the tests replace. jsdom has none, so then they go away again. */
function restoreRangeMethods() {
    for (const [name, descriptor] of rangeMethods) {
        if (descriptor) {
            Object.defineProperty(Range.prototype, name, descriptor);
        } else {
            Reflect.deleteProperty(Range.prototype, name);
        }
    }
}

beforeEach(async () => {
    vi.useFakeTimers();
    onRender.mockClear();
    // jsdom has no layout, so it has no boxes for text
    Range.prototype.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 10, 10);

    // jsdom does not scroll either
    vi.spyOn(window, 'scrollBy').mockImplementation(() => {});

    scrollListeners = new Set();
    const add = document.addEventListener.bind(document);
    const remove = document.removeEventListener.bind(document);
    vi.spyOn(document, 'addEventListener').mockImplementation((type: string, listener: any, options: any) => {
        if (type === 'scroll') scrollListeners.add(listener);
        add(type, listener, options);
    });
    vi.spyOn(document, 'removeEventListener').mockImplementation(
        (type: string, listener: any, options: any) => {
            if (type === 'scroll') scrollListeners.delete(listener);
            remove(type, listener, options);
        },
    );

    container = document.createElement('div');
    otherField = document.createElement('input');
    document.body.append(container, otherField);
    editor = new Editor({ extensions: [StarterKit], content: '<p>Some words to select</p>' });
    showEditor(true);
    root = createRoot(container);
    await render();
});

afterEach(() => {
    act(() => root.unmount());
    editor.destroy();
    container.remove();
    otherField.remove();
    restoreRangeMethods();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

async function render() {
    await act(async () => {
        root.render(
            <I18nProvider i18n={i18n}>
                <EditorContent editor={editor} />
                <Profiler id="menu" onRender={onRender}>
                    <SelectionBubbleMenu editor={editor} onRequestLinkEdit={vi.fn()} />
                </Profiler>
            </I18nProvider>,
        );
    });
}

/** Selects a word and waits for the delayed update of the menu. */
async function selectWord() {
    await act(async () => {
        editor.view.dom.focus();
        editor.commands.setTextSelection({ from: 1, to: 5 });
        await vi.advanceTimersByTimeAsync(300);
    });
}

const menu = () => container.querySelector<HTMLElement>('[data-testid="selection-bubble-menu"]');

function menuButton(name: string) {
    return menu()!.querySelector<HTMLElement>(`[aria-label="${name}"]`)!;
}

/** Puts the editor and its selection in view, or out of view. jsdom has no boxes of its own. */
function showEditor(inView: boolean) {
    const size = inView ? 500 : 0;
    vi.spyOn(editor.view.dom, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, size, size));
}

async function moveFocus(element: HTMLElement) {
    await act(async () => {
        element.focus();
        await vi.advanceTimersByTimeAsync(300);
    });
}

// OSS-1932: only a menu that shows follows the scroll
describe('SelectionBubbleMenu scroll listener', () => {
    it('is there only while the menu shows', async () => {
        expect(scrollListeners.size).toBe(0);

        await selectWord();
        expect(scrollListeners.size).toBe(1);

        await render();
        await act(async () => {
            editor.view.dom.blur();
            await vi.advanceTimersByTimeAsync(300);
        });
        expect(scrollListeners.size).toBe(0);
    });

    it('goes away with the menu', async () => {
        await selectWord();
        act(() => root.render(null));
        expect(scrollListeners.size).toBe(0);
    });

    it('does not come back when the editor is destroyed before the menu shows', async () => {
        await act(async () => {
            editor.view.dom.focus();
            editor.commands.setTextSelection({ from: 1, to: 5 });
        });
        act(() => root.render(null));
        editor.destroy();
        await act(() => vi.advanceTimersByTimeAsync(300));
        expect(scrollListeners.size).toBe(0);
    });

    it('moves the menu without a render, and only for a scroll around the editor', async () => {
        await selectWord();
        onRender.mockClear();
        const dispatch = vi.spyOn(editor.view, 'dispatch');
        const other = document.createElement('div');
        document.body.appendChild(other);

        await act(async () => {
            other.dispatchEvent(new Event('scroll'));
        });
        expect(dispatch).not.toHaveBeenCalled();

        await act(async () => {
            container.dispatchEvent(new Event('scroll'));
            editor.view.dom.dispatchEvent(new Event('scroll'));
        });
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(onRender).not.toHaveBeenCalled();
        other.remove();
    });
});

// OSS-2022: a mark moves the x of a selection end out of view, and the menu moved under the pointer
describe('SelectionBubbleMenu over a long selection', () => {
    // The text box of each position, by its x and y. The editor content is 500 by 500 from 0, 0.
    let ends: Record<number, { x: number; y: number }>;
    let last: number;

    beforeEach(() => {
        act(() => {
            editor.commands.setContent('<p>First words</p><p>Middle words</p><p>Last words</p>');
        });
        last = editor.state.doc.content.size - 1;
        ends = {};
        vi.spyOn(editor.view, 'coordsAtPos').mockImplementation(pos => {
            const { x, y } = ends[pos] ?? { x: 0, y: 0 };
            return { left: x, right: x, top: y, bottom: y + 20 };
        });
    });

    async function select(anchor: number, head: number) {
        await act(async () => {
            editor.view.dom.focus();
            editor.commands.setTextSelection({ from: anchor, to: head });
            await vi.advanceTimersByTimeAsync(300);
        });
    }

    /** Presses a menu button, and waits for the delayed update of the menu after the change. */
    async function press(name: string) {
        await act(async () => {
            menuButton(name).click();
            await vi.advanceTimersByTimeAsync(300);
        });
    }

    // jsdom gives the menu no size, so its left edge is the middle of what it goes over
    const position = () => ({ left: menu()!.style.left, top: menu()!.style.top });

    /** The box of every paragraph. A mark can render a paragraph again, as a new element. */
    function placeParagraphs(box: DOMRect) {
        vi.spyOn(HTMLParagraphElement.prototype, 'getBoundingClientRect').mockReturnValue(box);
    }

    /** Makes one element a box that scrolls sideways. jsdom has no layout of its own. */
    function scrollsSideways(element: Element) {
        const real = globalThis.getComputedStyle.bind(globalThis);
        vi.spyOn(globalThis, 'getComputedStyle').mockImplementation((node, pseudo) => {
            const style = real(node, pseudo);
            if (node !== element) {
                return style;
            }
            return new Proxy(style, {
                get: (target, key) => (key === 'overflowX' ? 'auto' : Reflect.get(target, key, target)),
            });
        });
    }

    // Proves the fix: the original menu moves by half of the change of the hidden end
    it.each([
        { case: 'below the view', upwards: false },
        { case: 'above the view, selected upwards', upwards: true },
    ])('stays in place when a mark moves the end $case', async ({ upwards }) => {
        // The first position is above the view, or the last one below it
        const [hidden, shown] = upwards ? [1, last] : [last, 1];
        const [anchor, head] = upwards ? [last, 1] : [1, last];
        const y = upwards ? -400 : 900;
        ends = { [shown]: { x: 40, y: upwards ? 200 : 100 }, [hidden]: { x: 300, y } };
        await select(anchor, head);
        const before = position();

        // The width of the bold text moves the end out of view
        ends[hidden] = { x: 740, y: y + 20 };
        await press('Bold');

        expect(position()).toEqual(before);
        expect(before.left, 'the middle of the editor content').toBe('250px');
        expect(editor.isActive('bold')).toBe(true);
        expect(editor.state.selection.anchor).toBe(anchor);
        expect(editor.state.selection.head).toBe(head);
        expect(menu()!.style.visibility).toBe('visible');
    });

    // Proves the fix for both ends out of view, on opposite sides
    it('stays in place when a mark moves an end and both ends are out of view', async () => {
        ends = { 1: { x: 40, y: -400 }, [last]: { x: 300, y: 900 } };
        await select(1, last);
        const before = position();

        ends[last] = { x: 740, y: 920 };
        await press('Italic');
        expect(position()).toEqual(before);
        expect(before.left).toBe('250px');
        expect(editor.isActive('italic')).toBe(true);
        expect(menu()!.style.visibility).toBe('visible');
    });

    // Proves the fix for a selection in one paragraph: the menu goes over that paragraph
    it('goes over the paragraph that holds the whole selection', async () => {
        // jsdom has no overflow value, so the paragraph also cuts off what is outside it sideways
        placeParagraphs(new DOMRect(60, 0, 200, 900));
        Range.prototype.getClientRects = () => [new DOMRect(140, 100, 120, 20)] as unknown as DOMRectList;
        ends = { 1: { x: 140, y: 100 }, 12: { x: 260, y: 880 } };
        await select(1, 12);
        const before = position();

        ends[12] = { x: 120, y: 900 };
        await press('Italic');
        expect(position()).toEqual(before);
        expect(before.left, 'the middle of the paragraph, not of the ends').toBe('160px');
        expect(editor.isActive('italic')).toBe(true);
    });

    // Keeps scroll following: the hidden end keeps its x, so the original passes too
    it('follows a scroll that keeps an end out of view', async () => {
        ends = { 1: { x: 40, y: 100 }, [last]: { x: 300, y: 900 } };
        await select(1, last);
        const before = position();

        ends = { 1: { x: 40, y: 50 }, [last]: { x: 300, y: 850 } };
        await act(async () => {
            container.dispatchEvent(new Event('scroll'));
            await vi.advanceTimersByTimeAsync(300);
        });
        expect(position().left).toBe(before.left);
        expect(position().top).not.toBe(before.top);
    });

    // Keeps the original behaviour for a selection with both ends in view
    it('follows both ends of a selection that is in view', async () => {
        ends = { 1: { x: 40, y: 100 }, 6: { x: 140, y: 100 } };
        await select(1, 6);
        expect(position().left).toBe('90px');

        ends[6] = { x: 160, y: 100 };
        await press('Bold');
        expect(position().left).toBe('100px');
    });

    // Keeps the original behaviour for a line that the edge of the view cuts through
    it('follows both ends of a selection on a line that is partly in view', async () => {
        ends = { 1: { x: 40, y: -10 }, 6: { x: 140, y: -10 } };
        await select(1, 6);
        expect(position().left).toBe('90px');
    });

    // Keeps the original behaviour: no selected text in view
    it('hides for a selection that is out of view', async () => {
        ends = { 1: { x: 40, y: 600 }, [last]: { x: 300, y: 900 } };
        await select(1, last);
        expect(menu()!.style.visibility).toBe('hidden');
    });

    // Keeps the original behaviour: the paragraph is out of view sideways
    it('hides for a selection in a paragraph that is out of view sideways', async () => {
        placeParagraphs(new DOMRect(600, 0, 300, 900));
        ends = { 1: { x: 640, y: 100 }, 12: { x: 700, y: 880 } };
        await select(1, 12);
        expect(menu()!.style.visibility).toBe('hidden');
    });

    // Keeps the original behaviour: the paragraph is in view, but it scrolled the text out sideways
    it('hides for a selection that a box scrolled out sideways', async () => {
        scrollsSideways(editor.view.dom.querySelector('p')!);
        placeParagraphs(new DOMRect(0, 0, 500, 900));
        Range.prototype.getClientRects = () => [new DOMRect(640, 100, 60, 20)] as unknown as DOMRectList;
        ends = { 1: { x: 640, y: 100 }, 12: { x: 700, y: 880 } };
        await select(1, 12);
        expect(menu()!.style.visibility).toBe('hidden');
    });

    // Keeps the original behaviour: selected cells use the plugin's own box
    it('goes over selected table cells as before', async () => {
        act(() => root.unmount());
        editor.destroy();
        editor = new Editor({
            extensions: [StarterKit, TableKit.configure({ table: { resizable: false } })],
            content: '<table><tr><td><p>One</p></td><td><p>Two</p></td></tr></table>',
        });
        showEditor(true);
        vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ left: 0, right: 0, top: 900, bottom: 920 });
        root = createRoot(container);
        await render();
        const cells = editor.view.dom.querySelectorAll('td');
        vi.spyOn(cells[0], 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 80, 30));
        vi.spyOn(cells[1], 'getBoundingClientRect').mockReturnValue(new DOMRect(180, 100, 80, 30));
        const positions: number[] = [];
        editor.state.doc.descendants((node, pos) => {
            if (node.type.name === 'tableCell') positions.push(pos);
        });

        await act(async () => {
            editor.view.dom.focus();
            editor.view.dispatch(
                editor.state.tr.setSelection(
                    CellSelection.create(editor.state.doc, positions[0], positions[1]),
                ),
            );
            await vi.advanceTimersByTimeAsync(300);
        });
        expect(position().left).toBe('180px');
        expect(menu()!.style.visibility).toBe('visible');
    });
});

// OSS-1932: a menu without the focus would follow the scroll over another field
describe('SelectionBubbleMenu focus', () => {
    it('hides when a menu button loses the focus to another field', async () => {
        await selectWord();
        await moveFocus(menuButton('Bold'));
        expect(menu()!.style.visibility).toBe('visible');

        await moveFocus(otherField);
        expect(menu()).toBeNull();
        expect(scrollListeners.size).toBe(0);

        const dispatch = vi.spyOn(editor.view, 'dispatch');
        await act(async () => {
            container.dispatchEvent(new Event('scroll'));
            await vi.advanceTimersByTimeAsync(300);
        });
        expect(dispatch).not.toHaveBeenCalled();
        expect(menu()).toBeNull();
        expect(document.activeElement).toBe(otherField);

        await moveFocus(editor.view.dom);
        expect(menu()).not.toBeNull();
        expect(scrollListeners.size).toBe(1);
    });

    it('hides when a menu button loses the focus to the page', async () => {
        await selectWord();
        await moveFocus(menuButton('Bold'));
        await act(async () => {
            menuButton('Bold').blur();
            await vi.advanceTimersByTimeAsync(300);
        });
        expect(menu()).toBeNull();
        expect(document.activeElement).toBe(document.body);
    });

    it('stays while the focus moves between its buttons and the editor', async () => {
        await selectWord();
        for (const name of ['Bold', 'Italic', 'Link']) {
            await moveFocus(menuButton(name));
            expect(menu()).not.toBeNull();
        }
        await moveFocus(editor.view.dom);
        expect(menu()).not.toBeNull();
        expect(scrollListeners.size).toBe(1);
    });

    // Tiptap skips the next blur of the editor after a press in the menu
    it('hides when the editor loses the focus after a press in the menu', async () => {
        await selectWord();
        await moveFocus(menuButton('Bold'));
        await act(async () => {
            menuButton('Italic').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        });
        await moveFocus(editor.view.dom);
        await moveFocus(otherField);
        expect(menu()).toBeNull();
        expect(scrollListeners.size).toBe(0);
    });

    it('returns the focus to the editor after a scroll hides a focused button', async () => {
        await selectWord();
        await moveFocus(menuButton('Bold'));
        showEditor(false);
        await act(async () => {
            container.dispatchEvent(new Event('scroll'));
            await vi.advanceTimersByTimeAsync(300);
        });
        expect(menu()!.style.visibility).toBe('hidden');
        expect(document.activeElement).toBe(editor.view.dom);
    });

    // The browser can move the focus to the page first, as the button hides
    it.each([false, true])(
        'leaves the focus in a field that gets it after the scroll, via the page: %s',
        async viaPage => {
            await selectWord();
            await moveFocus(menuButton('Bold'));
            showEditor(false);
            await act(async () => {
                container.dispatchEvent(new Event('scroll'));
                await Promise.resolve();
                if (viaPage) {
                    menuButton('Bold').blur();
                }
                otherField.focus();
                await vi.advanceTimersByTimeAsync(300);
            });
            expect(document.activeElement).toBe(otherField);
            expect(menu()).toBeNull();
        },
    );
});
