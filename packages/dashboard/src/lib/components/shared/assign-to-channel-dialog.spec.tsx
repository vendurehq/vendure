import { DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { i18n as globalI18n, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AssignToChannelDialog } from './assign-to-channel-dialog.js';

vi.mock('@/vdb/hooks/use-channel.js', () => ({
    useChannel: () => ({
        channels: [
            { id: '1', code: DEFAULT_CHANNEL_CODE },
            { id: '2', code: 'uk-store' },
            { id: '3', code: 'de-store' },
        ],
        // The dialog does not offer the active Channel
        activeChannel: { id: '3', code: 'de-store' },
    }),
}));

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock('@/vdb/components/ui/sonner.js', () => ({ toast: { error: toastError } }));

const onOpenChange = vi.fn();
const mutationFn = vi.fn(() => Promise.resolve({}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
// The toasts use `plural` from `@lingui/core/macro`, which reads the global instance
globalI18n.loadAndActivate({ locale: 'en', messages: {} });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    onOpenChange.mockClear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() =>
        root.render(
            <I18nProvider i18n={i18n}>
                <QueryClientProvider client={new QueryClient()}>
                    <AssignToChannelDialog
                        open
                        onOpenChange={onOpenChange}
                        entityIds={['1']}
                        entityType="products"
                        mutationFn={mutationFn}
                        buildInput={channelId => ({ channelId })}
                    />
                </QueryClientProvider>
            </I18nProvider>,
        ),
    );
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

function optionNames() {
    return Array.from(document.querySelectorAll('[role="option"]')).map(option => option.textContent);
}

async function search(text: string) {
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
        input.focus();
        setValue.call(input, text);
        input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
    });
    return optionNames();
}

// OSS-1793 — the search and the chip's remove button must use the name the option shows.
describe('AssignToChannelDialog', () => {
    // OSS-1731
    it('dismisses the channel list before the dialog when Escape is pressed in the field', async () => {
        await search('uk');
        const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
        const escape = () =>
            act(async () => {
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            });

        expect(input.getAttribute('aria-expanded')).toBe('true');
        await escape();
        expect(input.getAttribute('aria-expanded')).toBe('false');
        expect(onOpenChange).not.toHaveBeenCalled();

        await escape();
        expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything());
    });

    it.each([
        { text: 'default chan', found: ['Default channel'] },
        { text: 'uk-st', found: ['uk-store'] },
        { text: DEFAULT_CHANNEL_CODE, found: [] },
    ])('finds $found when the user types "$text"', async ({ text, found }) => {
        expect(await search(text)).toEqual(found);
    });

    it('names the default channel option and the remove button of its chip', async () => {
        await search('default');
        const option = document.querySelector<HTMLElement>('[role="option"]')!;
        expect(option.textContent).toBe('Default channel');

        await act(async () => option.click());

        expect(document.querySelector('button[aria-label^="Remove"]')?.getAttribute('aria-label')).toBe(
            'Remove Default channel',
        );
    });

    // OSS-1803 — one entity reads in the singular, whatever noun the caller passes
    it('describes one entity in the singular', () => {
        expect(document.body.textContent).toContain('Select channels to assign 1 item to');
    });

    // OSS-1803 — the failure toast must not show the code of the default channel.
    // OSS-1842 — one entity reads "1 item", not "1 products"
    it('names the default channel when assigning to it fails', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        mutationFn.mockRejectedValueOnce(new Error('nope'));
        await search('default');
        await act(async () => document.querySelector<HTMLElement>('[role="option"]')!.click());

        const assign = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Assign')!;
        await act(async () => assign.click());

        await vi.waitFor(() =>
            expect(toastError).toHaveBeenCalledWith('Failed to assign 1 item to 1 channel', {
                description: 'Default channel',
            }),
        );
    });
});
