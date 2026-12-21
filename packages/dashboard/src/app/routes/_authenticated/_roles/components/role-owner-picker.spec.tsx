import { setupI18n } from '@lingui/core';
import { screen } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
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
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() =>
        root.render(
            <I18nProvider i18n={i18n}>
                <RoleOwnerPicker owner={undefined} onKindChange={() => {}} onChange={() => {}} {...props} />
            </I18nProvider>,
        ),
    );
    return {
        container,
        unmount: () => {
            act(() => root.unmount());
            container.remove();
        },
    };
}

// The kinds are the options of the Owner select, which opens in a popup outside the container
async function offeredKinds(container: HTMLElement) {
    const trigger = container.querySelector('[aria-label="Owner"]') as HTMLElement;
    await act(async () => {
        await userEvent.setup().click(trigger);
    });
    return (await screen.findAllByRole('option')).map(option => option.textContent);
}

describe('RoleOwnerPicker', () => {
    it('offers shared, a Store and a Seller by default', async () => {
        const { container, unmount } = render({});
        expect(await offeredKinds(container)).toEqual(['Shared', 'A Store', 'A Seller']);
        unmount();
    });

    it('offers only the kinds given, and starts with the first', async () => {
        const { container, unmount } = render({ kinds: ['STORE', 'SELLER'] });
        expect(await offeredKinds(container)).toEqual(['A Store', 'A Seller']);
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
        expect(container.querySelector('[aria-label="Owner"]')).toBeNull();
        expect(container.querySelector('[data-testid="entity-combobox"]')?.textContent).toBe('STORE');
        unmount();
    });
});
