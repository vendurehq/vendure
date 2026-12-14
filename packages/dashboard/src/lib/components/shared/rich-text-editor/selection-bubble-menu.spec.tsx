import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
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
