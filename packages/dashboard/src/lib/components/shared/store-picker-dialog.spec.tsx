import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StorePickerDialog } from './store-picker-dialog.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

if (!(window as any).PointerEvent) {
    (window as any).PointerEvent = class extends MouseEvent {};
}

vi.mock('@/vdb/hooks/use-scope-lists.js', () => ({
    useScopeStoreList: () => ({
        items: [
            { id: '2', code: 'brand-alpha' },
            { id: '3', code: 'brand-beta' },
            { id: '4', code: 'brand-gamma' },
        ],
        hasNextPage: false,
        fetchNextPage: vi.fn(),
        isLoading: false,
        isFetchingNextPage: false,
    }),
}));

vi.mock('@/vdb/hooks/use-store-listings.js', () => ({
    // The administrator may not create orders in brand-gamma
    useCanSelectStore: () => (id: string) => id !== '4',
}));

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
    document.body.innerHTML = '';
});

async function render(element: React.ReactElement) {
    await act(async () => root.render(<I18nProvider i18n={i18n}>{element}</I18nProvider>));
}

const option = (code: string) =>
    document.querySelector<HTMLElement>(`[data-testid="store-picker-option-${code}"]`)!;
const confirm = () => document.querySelector<HTMLButtonElement>('[data-testid="store-picker-confirm"]')!;

function dialog(props: Partial<React.ComponentProps<typeof StorePickerDialog>>) {
    return (
        <StorePickerDialog
            open
            onOpenChange={vi.fn()}
            title="Choose a Store"
            confirmLabel="Create"
            onConfirm={vi.fn()}
            {...props}
        />
    );
}

// OSS-2005 — a new draft order is created in the one Store the administrator picks
describe('StorePickerDialog with multiple={false}', () => {
    it('shows radio buttons, and confirms the last Store picked', async () => {
        const onConfirm = vi.fn();
        await render(dialog({ multiple: false, onConfirm }));
        expect(document.querySelectorAll('[role="radio"]')).toHaveLength(3);
        expect(document.querySelectorAll('[role="checkbox"]')).toHaveLength(0);
        expect(confirm().disabled).toBe(true);
        await act(async () => option('brand-alpha').querySelector<HTMLElement>('[role="radio"]')!.click());
        await act(async () => option('brand-beta').querySelector<HTMLElement>('[role="radio"]')!.click());
        await act(async () => confirm().click());
        expect(onConfirm).toHaveBeenCalledWith(['3']);
    });

    it('does not pick a Store without the required permission', async () => {
        await render(dialog({ multiple: false }));
        await act(async () => option('brand-gamma').querySelector<HTMLElement>('[role="radio"]')!.click());
        expect(confirm().disabled).toBe(true);
    });

    it('keeps checkboxes and several Stores by default', async () => {
        const onConfirm = vi.fn();
        await render(dialog({ onConfirm }));
        expect(document.querySelectorAll('[role="radio"]')).toHaveLength(0);
        await act(async () => option('brand-alpha').querySelector<HTMLElement>('[role="checkbox"]')!.click());
        await act(async () => option('brand-beta').querySelector<HTMLElement>('[role="checkbox"]')!.click());
        await act(async () => confirm().click());
        expect(onConfirm).toHaveBeenCalledWith(['2', '3']);
    });
});
