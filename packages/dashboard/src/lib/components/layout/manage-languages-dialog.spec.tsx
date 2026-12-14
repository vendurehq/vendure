import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ManageLanguagesDialog } from './manage-languages-dialog.js';

const query = vi.hoisted(() => vi.fn());
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query, mutate: vi.fn() } }));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({ usePermissions: () => ({ hasPermissions: () => true }) }));
vi.mock('@/vdb/hooks/use-scope.js', () => {
    const market = {
        id: '1',
        code: 'default',
        availableLanguageCodes: ['en'],
        defaultLanguageCode: 'en',
    };
    return { useScope: () => ({ scope: { kind: 'STORE', storeId: '1' }, market, refresh: () => {} }) };
});
vi.mock('@/vdb/hooks/use-sorted-languages.js', () => ({ useSortedLanguages: () => [] }));
vi.mock('@/vdb/components/shared/store-code-label.js', () => ({ StoreCodeLabel: () => null }));
vi.mock('@/vdb/components/shared/language-selector.js', () => ({ LanguageSelector: () => null }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const noLanguages = 'No global languages configured';
const failed = 'Failed to load global settings';
const text = () => document.body.textContent;
const settle = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 20)));
/**
 * Waits until the dialog shows the text. A fixed wait is not enough on a busy machine: the query's
 * rejection and the renders after it can take longer than one tick.
 */
const waitForText = (expected: string) =>
    vi.waitFor(
        async () => {
            await settle();
            expect(text()).toContain(expected);
        },
        { timeout: 5_000, interval: 20 },
    );

// OSS-1799
describe('ManageLanguagesDialog global settings', () => {
    let root: Root;

    beforeEach(() => {
        query.mockReset();
        root = createRoot(document.body.appendChild(document.createElement('div')));
    });

    afterEach(() => {
        act(() => root.unmount());
        document.body.innerHTML = '';
    });

    async function open() {
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        act(() =>
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <ManageLanguagesDialog open onClose={vi.fn()} />
                    </I18nProvider>
                </QueryClientProvider>,
            ),
        );
        await settle();
    }

    it('does not say that no languages are configured while the settings load', async () => {
        query.mockReturnValue(new Promise(() => {}));
        await open();

        expect(text()).toContain('Loading global settings...');
        expect(text()).not.toContain(noLanguages);
    });

    it('loads the settings with "Try again" after a failure', async () => {
        query.mockRejectedValueOnce(new Error('Failed'));
        await open();

        await waitForText(failed);
        expect(text()).not.toContain(noLanguages);

        let answer: (value: unknown) => void = () => {};
        query.mockReturnValueOnce(new Promise(resolve => (answer = resolve)));
        const tryAgain = Array.from(document.querySelectorAll('button')).find(
            button => button.textContent === 'Try again',
        );
        expect(tryAgain).toBeDefined();
        act(() => tryAgain?.click());
        await waitForText('Loading global settings...');

        await act(async () => answer({ globalSettings: { id: '1', availableLanguages: ['en'] } }));
        await waitForText('Select Available Languages');
        expect(text()).not.toContain(failed);
    });

    it('says that no languages are configured when the settings have none', async () => {
        query.mockResolvedValue({ globalSettings: { id: '1', availableLanguages: [] } });
        await open();

        await waitForText(noLanguages);
    });
});
