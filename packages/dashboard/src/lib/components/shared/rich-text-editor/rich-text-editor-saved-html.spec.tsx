import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Editor } from '@tiptap/core';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RichTextEditor } from './rich-text-editor.js';

// The real client pulls in the whole GraphQL schema, which makes the test slow to load
vi.mock('@/vdb/graphql/api.js', () => ({ api: { mutate: () => vi.fn() } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no layout. ProseMirror asks ranges for their rects when it places the bubble menus.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();
// The toolbar measures itself
vi.stubGlobal(
    'ResizeObserver',
    class {
        observe() {}
        disconnect() {}
    },
);

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

const content = [
    '<p><a href="https://vendure.io">link</a></p>',
    '<p><img src="https://vendure.io/image.png"></p>',
    '<table><tbody><tr><th><p>header</p></th></tr><tr><td><p>cell</p></td></tr></tbody></table>',
].join('');

let root: Root | undefined;
let container: HTMLElement | undefined;

async function renderEditor(value: string) {
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    await act(async () => {
        root?.render(
            <I18nProvider i18n={i18n}>
                <QueryClientProvider client={new QueryClient()}>
                    <RichTextEditor value={value} onChange={() => undefined} />
                </QueryClientProvider>
            </I18nProvider>,
        );
    });
    // Tiptap sets `editor` on its contenteditable element
    return (container.querySelector('.rich-text-editor') as HTMLElement & { editor: Editor }).editor;
}

describe('RichTextEditor saved HTML', () => {
    afterEach(async () => {
        await act(async () => root?.unmount());
        container?.remove();
    });

    it('adds no class to links, images and tables', async () => {
        const editor = await renderEditor(content);
        const html = editor.getHTML();

        expect(html).toContain('<a ');
        expect(html).toContain('<img ');
        expect(html).toContain('<th ');
        expect(html).toContain('<td ');
        expect(html).not.toContain('class=');
    });
});
