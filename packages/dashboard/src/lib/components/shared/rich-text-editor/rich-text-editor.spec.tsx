import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import type { Editor } from '@tiptap/react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RichTextEditor } from './rich-text-editor.js';
import { formatShortcut } from './toolbar-button.js';

vi.mock('@/vdb/graphql/api.js', () => ({ api: { mutate: () => vi.fn() } }));

// The first editor is destroyed before the component commits, as useEditor does for an
// editor whose render does not commit within a tick (a page that is slow to open)
const mockState = vi.hoisted(() => ({ destroyFirstEditor: false }));
vi.mock('@tiptap/react', async importOriginal => {
    const actual = await importOriginal<typeof import('@tiptap/react')>();
    return {
        ...actual,
        useEditor: (...args: Parameters<typeof actual.useEditor>) => {
            const editor = actual.useEditor(...args);
            if (mockState.destroyFirstEditor && editor && !editor.isDestroyed) {
                mockState.destroyFirstEditor = false;
                editor.destroy();
            }
            return editor;
        },
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no CSS.escape, which the design system's popup alignment uses.
globalThis.CSS ??= {} as typeof CSS;
CSS.escape ??= (value: string) => value.replace(/[^\w-]/g, char => `\\${char}`);
// jsdom has no PointerEvent, which Base UI creates for keyboard presses on menu items.
globalThis.PointerEvent ??= class extends MouseEvent {} as typeof PointerEvent;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const queryClient = new QueryClient();

let container: HTMLDivElement;
let root: Root;
let uncaughtErrors: unknown[];

beforeEach(() => {
    uncaughtErrors = [];
    mockState.destroyFirstEditor = false;
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container, {
        onUncaughtError: error => uncaughtErrors.push(error),
        onCaughtError: error => uncaughtErrors.push(error),
    });
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
});

async function render(invalid?: boolean, value = '') {
    await act(async () => {
        root.render(
            <I18nProvider i18n={i18n}>
                <QueryClientProvider client={queryClient}>
                    <RichTextEditor value={value} onChange={vi.fn()} invalid={invalid} />
                </QueryClientProvider>
            </I18nProvider>,
        );
    });
}

const editorElement = () => container.querySelector('.rich-text-editor');

// OSS-1852 — the create pages of products and collections showed "We couldn't load this page"
describe('RichTextEditor first mount', () => {
    for (const invalid of [undefined, false, true]) {
        it(`mounts with invalid=${String(invalid)}`, async () => {
            await render(invalid);

            expect(uncaughtErrors).toEqual([]);
            expect(editorElement()?.hasAttribute('aria-invalid')).toBe(invalid === true);
        });

        it(`mounts with invalid=${String(invalid)} when the first editor is destroyed before it commits`, async () => {
            mockState.destroyFirstEditor = true;
            await render(invalid);

            expect(uncaughtErrors).toEqual([]);
            expect(editorElement()?.hasAttribute('aria-invalid')).toBe(invalid === true);
        });
    }

    it('follows a later change of the invalid state after the editor was replaced', async () => {
        mockState.destroyFirstEditor = true;
        await render(false);
        expect(editorElement()?.hasAttribute('aria-invalid')).toBe(false);

        await render(true);
        expect(uncaughtErrors).toEqual([]);
        expect(editorElement()?.getAttribute('aria-invalid')).toBe('true');

        await render(false);
        expect(editorElement()?.hasAttribute('aria-invalid')).toBe(false);
    });
});

// OSS-1533 — the toolbar has no width in jsdom, so every item is in this menu
describe('RichTextEditor overflow menu', () => {
    const editor = () => (editorElement() as HTMLElement & { editor: Editor }).editor;
    const items = () => Array.from(document.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
    const item = (label: string) => {
        const match = items().find(element => element.textContent?.startsWith(label));
        if (!match) throw new Error(`No menu item "${label}"`);
        return match;
    };

    async function openMenu() {
        const trigger = container.querySelector<HTMLElement>('[aria-label="More formatting options"]')!;
        await act(async () => userEvent.click(trigger));
        await vi.waitFor(() => expect(items().length).toBeGreaterThan(0));
    }

    async function renderSelected(value: string) {
        await render(undefined, value);
        await act(async () => {
            editor().commands.selectAll();
        });
    }

    it('marks each active format of the selection as checked', async () => {
        await renderSelected('<p><strong><s>Text</s></strong></p>');
        await openMenu();

        const checked = items().filter(element => element.getAttribute('aria-checked') === 'true');
        expect(checked).toEqual([item('Bold'), item('Strikethrough')]);
        expect(item('Italic').getAttribute('aria-checked')).toBe('false');
    });

    it('announces only the formats as toggles', async () => {
        await renderSelected('<p>Text</p>');
        await openMenu();

        const labels = (role: string) =>
            items()
                .filter(element => element.getAttribute('role') === role)
                .map(
                    element => Array.from(element.childNodes).find(node => node.nodeType === 3)?.textContent,
                );
        expect(labels('menuitemcheckbox')).toEqual([
            'Bold',
            'Italic',
            'Underline',
            'Strikethrough',
            'Inline code',
            'Bullet list',
            'Ordered list',
            'Blockquote',
            'Code block',
        ]);
        expect(labels('menuitem')).toEqual([
            'Link',
            'Image',
            'Insert table',
            'Horizontal rule',
            'Clear formatting',
            'Undo',
            'Redo',
        ]);
    });

    it('shows the shortcuts in the shortcut slot', async () => {
        await renderSelected('<p>Text</p>');
        await openMenu();

        const shortcut = (label: string) =>
            item(label).querySelector('[data-slot="dropdown-menu-shortcut"]')?.textContent;
        expect(shortcut('Bold')).toBe(formatShortcut('mod+B'));
        expect(shortcut('Undo')).toBe(formatShortcut('mod+Z'));
        expect(shortcut('Image')).toBeUndefined();
    });

    const presses = {
        click: (element: HTMLElement) => userEvent.click(element),
        Enter: async (element: HTMLElement) => {
            element.focus();
            await userEvent.keyboard('{Enter}');
        },
        Space: async (element: HTMLElement) => {
            element.focus();
            await userEvent.keyboard(' ');
        },
    };
    for (const [name, press] of Object.entries(presses)) {
        it(`toggles a format once and closes the menu on ${name}`, async () => {
            await renderSelected('<p>Text</p>');
            let updates = 0;
            editor().on('update', () => updates++);

            await openMenu();
            await act(async () => press(item('Bold')));
            await vi.waitFor(() => expect(items()).toEqual([]));
            expect(editor().getHTML()).toBe('<p><strong>Text</strong></p>');
            expect(updates).toBe(1);

            await openMenu();
            await act(async () => press(item('Bold')));
            await vi.waitFor(() => expect(items()).toEqual([]));
            expect(editor().getHTML()).toBe('<p>Text</p>');
            expect(updates).toBe(2);
        });
    }
});
