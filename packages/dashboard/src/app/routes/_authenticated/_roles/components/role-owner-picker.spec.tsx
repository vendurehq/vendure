import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const { useScopeEntityPages } = vi.hoisted(() => ({
    useScopeEntityPages: vi.fn((_options: { kind: string; ids: 'ALL' | string[] }) => ({ items: [] })),
}));

vi.mock('../../_administrators/hooks/use-scope-entity-pages.js', () => ({ useScopeEntityPages }));
vi.mock('../../_administrators/components/scope-entity-combobox.js', () => ({
    ScopeEntityCombobox: ({ kind }: { kind: string }) => <div data-testid="entity-combobox">{kind}</div>,
}));
vi.mock('./role-owner-label.js', () => ({ RoleOwnerLabel: () => null }));

import { RoleOwnerPicker } from './role-owner-picker.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function render(props: Partial<Parameters<typeof RoleOwnerPicker>[0]>) {
    const i18n = setupI18n();
    i18n.loadAndActivate({ locale: 'en', messages: {} });
    const container = document.createElement('div');
    const root = createRoot(container);
    act(() =>
        root.render(
            <I18nProvider i18n={i18n}>
                <RoleOwnerPicker owner={undefined} onKindChange={() => {}} onChange={() => {}} {...props} />
            </I18nProvider>,
        ),
    );
    return { container, unmount: () => act(() => root.unmount()) };
}

describe('RoleOwnerPicker', () => {
    it('offers shared, a Store and a Seller by default', () => {
        const { container, unmount } = render({});
        const options = [...container.querySelectorAll('option')].map(option => option.value);
        expect(options).toEqual(['GLOBAL', 'STORE', 'SELLER']);
        unmount();
    });

    it('offers only the kinds given, and starts with the first', () => {
        const { container, unmount } = render({ kinds: ['STORE', 'SELLER'] });
        const options = [...container.querySelectorAll('option')].map(option => option.value);
        expect(options).toEqual(['STORE', 'SELLER']);
        expect(container.querySelector('[data-testid="entity-combobox"]')?.textContent).toBe('STORE');
        unmount();
    });

    it('lists every Store and Seller by default', () => {
        useScopeEntityPages.mockClear();
        const { unmount } = render({ kinds: ['STORE'] });
        expect(useScopeEntityPages).toHaveBeenLastCalledWith(
            expect.objectContaining({ kind: 'STORE', ids: 'ALL' }),
        );
        unmount();
    });

    it('lists only the Stores given', () => {
        useScopeEntityPages.mockClear();
        const { unmount } = render({ kinds: ['STORE', 'SELLER'], storeIds: ['1', '2'], sellerIds: ['5'] });
        expect(useScopeEntityPages).toHaveBeenLastCalledWith(
            expect.objectContaining({ kind: 'STORE', ids: ['1', '2'] }),
        );
        unmount();
    });

    it('lists only the Sellers given for a Seller owner', () => {
        useScopeEntityPages.mockClear();
        const { unmount } = render({
            kinds: ['STORE', 'SELLER'],
            owner: { kind: 'SELLER' },
            storeIds: ['1', '2'],
            sellerIds: ['5'],
        });
        expect(useScopeEntityPages).toHaveBeenLastCalledWith(
            expect.objectContaining({ kind: 'SELLER', ids: ['5'] }),
        );
        unmount();
    });

    it('shows no kind select for one kind', () => {
        const { container, unmount } = render({ kinds: ['STORE'] });
        expect(container.querySelector('select')).toBeNull();
        expect(container.querySelector('[data-testid="entity-combobox"]')?.textContent).toBe('STORE');
        unmount();
    });
});
