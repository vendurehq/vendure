import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StoreSelector } from './store-selector.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has neither; Base UI uses both when it opens a list.
if (!(window as any).PointerEvent) {
    (window as any).PointerEvent = class extends MouseEvent {};
}
Element.prototype.scrollIntoView ??= () => {};

vi.mock('@/vdb/hooks/use-scope-lists.js', () => ({
    useScopeStoreList: () => ({
        items: [
            { id: '2', code: 'brand-alpha' },
            { id: '3', code: 'brand-beta' },
        ],
        totalItems: 2,
        hasNextPage: false,
        fetchNextPage: vi.fn(),
        isLoading: false,
        isFetchingNextPage: false,
    }),
}));
vi.mock('@/vdb/hooks/use-scope-labels.js', () => ({
    useScopeLabels: () => ({ labelFor: (scope: { storeId: string }) => `Store ${scope.storeId}` }),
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

function render(element: React.ReactElement) {
    act(() => root.render(<I18nProvider i18n={i18n}>{element}</I18nProvider>));
}

const trigger = () => container.querySelector<HTMLElement>('[data-testid="store-picker"]')!;

async function open() {
    await act(async () => trigger().click());
}

const options = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));

// OSS-2005 — the order list offers "All Stores" to administrators who can work globally
describe('StoreSelector', () => {
    it('offers Stores only without allStores', async () => {
        render(<StoreSelector value="2" onChange={vi.fn()} />);
        expect(trigger().textContent).toContain('Store 2');
        await open();
        expect(options().map(option => option.textContent)).toEqual(['brand-alpha', 'brand-beta']);
    });

    it('offers "All Stores" first with allStores, and shows it while it is selected', async () => {
        render(
            <StoreSelector
                value={undefined}
                onChange={vi.fn()}
                allStores={{ selected: true, onSelect: vi.fn() }}
            />,
        );
        expect(trigger().textContent).toContain('All Stores');
        await open();
        expect(options().map(option => option.textContent)).toEqual([
            'All Stores',
            'brand-alpha',
            'brand-beta',
        ]);
    });

    it('names neither a Store nor "All Stores" while neither is picked', () => {
        render(
            <StoreSelector
                value={undefined}
                onChange={vi.fn()}
                allStores={{ selected: false, onSelect: vi.fn() }}
            />,
        );
        expect(trigger().textContent).toBe('Store');
    });

    it('calls allStores.onSelect for "All Stores" and onChange for a Store', async () => {
        const onChange = vi.fn();
        const onSelect = vi.fn();
        render(<StoreSelector value="2" onChange={onChange} allStores={{ selected: false, onSelect }} />);
        await open();
        await act(async () => options()[0].click());
        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(onChange).not.toHaveBeenCalled();
        await open();
        await act(async () => options()[2].click());
        expect(onChange).toHaveBeenCalledWith('3');
    });

    it('takes the id and the error of a form field, and asks for a Store while none is picked', async () => {
        const onChange = vi.fn();
        render(
            <StoreSelector variant="field" id="store" aria-invalid value={undefined} onChange={onChange} />,
        );
        expect(trigger().id).toBe('store');
        expect(trigger().getAttribute('aria-invalid')).toBe('true');
        expect(trigger().textContent).toBe('Choose a Store');
        await open();
        await act(async () => options()[1].click());
        expect(onChange).toHaveBeenCalledWith('3');
    });

    it('shows only the name of the picked Store in a form field, which has its own label', () => {
        render(<StoreSelector variant="field" value="2" onChange={vi.fn()} />);
        expect(trigger().textContent).toBe('Store 2');
    });
});
