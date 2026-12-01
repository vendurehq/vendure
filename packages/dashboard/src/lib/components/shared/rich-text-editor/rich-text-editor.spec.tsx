import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RichTextEditor } from './rich-text-editor.js';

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

async function render(invalid?: boolean) {
    await act(async () => {
        root.render(
            <I18nProvider i18n={i18n}>
                <QueryClientProvider client={queryClient}>
                    <RichTextEditor value="" onChange={vi.fn()} invalid={invalid} />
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
