import { DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChannelSelector } from './channel-selector.js';

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query: vi.fn() } }));
vi.mock('@/vdb/hooks/use-channel.js', () => ({
    useChannel: () => ({
        channels: [
            { id: '1', code: DEFAULT_CHANNEL_CODE },
            { id: '2', code: 'uk-store' },
        ],
    }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

function renderSelector(value: string[]) {
    act(() =>
        root.render(
            <I18nProvider i18n={i18n}>
                <QueryClientProvider client={new QueryClient()}>
                    <ChannelSelector multiple value={value} onChange={() => undefined} ownChannelsOnly />
                </QueryClientProvider>
            </I18nProvider>,
        ),
    );
}

async function search(text: string) {
    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
        input.focus();
        setValue.call(input, text);
        input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
    });
    return Array.from(document.querySelectorAll('[role="option"]')).map(option => option.textContent);
}

// OSS-1776 — the chip's remove button and the search must use the name the chip shows.
describe('ChannelSelector', () => {
    it.each([
        { id: '1', name: 'Default channel' },
        { id: '2', name: 'uk-store' },
    ])('names the remove button of the $name chip after the chip', ({ id, name }) => {
        renderSelector([id]);

        expect(container.querySelector('[data-slot="combobox-chip"]')?.textContent).toBe(name);
        expect(container.querySelector('button[aria-label^="Remove"]')?.getAttribute('aria-label')).toBe(
            `Remove ${name}`,
        );
    });

    it.each([
        { text: 'default chan', found: ['Default channel'] },
        { text: 'uk-st', found: ['uk-store'] },
        { text: DEFAULT_CHANNEL_CODE, found: [] },
    ])('finds $found when the user types "$text"', async ({ text, found }) => {
        renderSelector([]);

        expect(await search(text)).toEqual(found);
    });
});
