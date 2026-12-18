import { PageContext } from '@/vdb/framework/layout-engine/page-provider.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen } from '@testing-library/dom';
import { getOperationAST } from 'graphql';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AddOptionGroupDialog } from './add-option-group-dialog.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The option group search uses it, and jsdom does not provide it
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

const { query, mutate } = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));
vi.mock('@/vdb/graphql/api.js', () => ({
    api: { query, mutate: (document: unknown) => (variables: unknown) => mutate(document, variables) },
}));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ settings: { displayLanguage: 'en', contentLanguage: 'de' } }),
}));
// All Stores, in a shop without English
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({ isGlobal: true }) }));
vi.mock('@/vdb/hooks/use-server-config.js', () => ({
    useServerConfig: () => ({ availableLanguages: ['de', 'fr'] }),
}));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

describe('AddOptionGroupDialog', () => {
    let container: HTMLDivElement;
    let root: Root;
    let client: QueryClient;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        client = new QueryClient();
        query.mockImplementation(async document =>
            getOperationAST(document)?.name?.value === 'ProductOwnerForOptionGroup'
                ? { product: { id: '1', owner: { kind: 'GLOBAL' } } }
                : { productOptionGroups: { items: [], totalItems: 0 } },
        );
        mutate.mockReset().mockResolvedValue({ createProductOptionGroup: { id: '5' } });
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        client.clear();
    });

    it('creates the option group and its options in the default language of the scope', async () => {
        await act(async () =>
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <PageContext.Provider value={{ pageId: 'product-detail' }}>
                            <AddOptionGroupDialog productId="1" />
                        </PageContext.Provider>
                    </I18nProvider>
                </QueryClientProvider>,
            ),
        );
        await act(async () => screen.getByRole('button', { name: 'Add option group' }).click());
        await act(async () => fireEvent.click(await screen.findByRole('tab', { name: 'Create new' })));
        await act(async () => {
            fireEvent.change(screen.getByPlaceholderText('e.g. Size'), { target: { value: 'Farbe' } });
            fireEvent.change(screen.getByPlaceholderText('Enter value and press Enter'), {
                target: { value: 'Blau' },
            });
        });
        await act(async () =>
            fireEvent.keyDown(screen.getByPlaceholderText('Enter value and press Enter'), { key: 'Enter' }),
        );
        const save = screen.getByRole('button', { name: 'Save option group' });
        await act(() => vi.waitFor(() => expect(save).toHaveProperty('disabled', false)));
        await act(async () => save.click());
        await act(() => vi.waitFor(() => expect(mutate).toHaveBeenCalled()));

        const { input } = mutate.mock.calls[0][1];
        expect(input.translations).toEqual([{ languageCode: 'de', name: 'Farbe' }]);
        expect(input.options).toEqual([
            { code: 'blau', translations: [{ languageCode: 'de', name: 'Blau' }] },
        ]);
    });
});
