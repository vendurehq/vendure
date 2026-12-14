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

beforeEach(async () => {
    vi.useFakeTimers();
    onRender.mockClear();
    // jsdom has no layout, so it has no boxes for text
    Range.prototype.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 10, 10);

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
    document.body.appendChild(container);
    editor = new Editor({ extensions: [StarterKit], content: '<p>Some words to select</p>' });
    root = createRoot(container);
    await render();
});

afterEach(() => {
    act(() => root.unmount());
    editor.destroy();
    container.remove();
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
