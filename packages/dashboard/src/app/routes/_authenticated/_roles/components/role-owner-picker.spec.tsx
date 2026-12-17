import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../_administrators/hooks/use-scope-entity-pages.js', () => ({
    useScopeEntityPages: () => ({ items: [] }),
}));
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

// OSS-2005 — the owner picker offers only the owners a record can have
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

    it('shows no kind select for one kind', () => {
        const { container, unmount } = render({ kinds: ['STORE'] });
        expect(container.querySelector('select')).toBeNull();
        expect(container.querySelector('[data-testid="entity-combobox"]')?.textContent).toBe('STORE');
        unmount();
    });
});
