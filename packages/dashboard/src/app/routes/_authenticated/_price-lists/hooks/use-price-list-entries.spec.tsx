import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mutate = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('@/vdb/graphql/api.js', () => ({ api: { mutate } }));
vi.mock('sonner', () => ({ toast }));

import { savePriceListEntryChangesDocument } from '../price-lists.graphql.js';

import { usePriceListEntries } from './use-price-list-entries.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Entries = ReturnType<typeof usePriceListEntries>;

function Harness({ onResult }: Readonly<{ onResult: (entries: Entries) => void }>) {
    onResult(usePriceListEntries('list-1'));
    return null;
}

describe('usePriceListEntries()', () => {
    let root: ReturnType<typeof createRoot>;
    let queryClient: QueryClient;
    let result: Entries;
    const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

    beforeEach(async () => {
        root = createRoot(document.createElement('div'));
        queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
        mutate.mockReset();
        toast.success.mockReset();
        toast.error.mockReset();
        await act(async () => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <QueryClientProvider client={queryClient}>
                        <Harness onResult={entries => (result = entries)} />
                    </QueryClientProvider>
                </I18nProvider>,
            );
        });
    });

    afterEach(() => {
        act(() => root.unmount());
        queryClient.clear();
    });

    it('saves an entry as an upsert which replaces whatever entry the list holds', async () => {
        mutate.mockResolvedValue({ savePriceListEntryChanges: { saved: true, entries: [], failures: [] } });
        await act(() =>
            result.saveEntry({ productVariantId: 'v1', type: 'FIXED_PRICE', price: 1250, minQuantity: 5 }),
        );

        expect(mutate).toHaveBeenCalledWith(savePriceListEntryChangesDocument, {
            input: {
                upserts: [
                    {
                        priceListId: 'list-1',
                        entry: { productVariantId: 'v1', type: 'FIXED_PRICE', price: 1250, minQuantity: 5 },
                    },
                ],
            },
        });
        expect(toast.success).toHaveBeenCalled();
    });

    it('removes entries by their variant and minimum quantity', async () => {
        mutate.mockResolvedValue({ savePriceListEntryChanges: { saved: true, entries: [], failures: [] } });
        await act(async () => {
            result.deleteEntries([{ productVariantId: 'v2', minQuantity: 10 }]);
        });

        expect(mutate).toHaveBeenCalledWith(savePriceListEntryChangesDocument, {
            input: { removals: [{ priceListId: 'list-1', productVariantId: 'v2', minQuantity: 10 }] },
        });
    });

    it('rejects a save which the server refused, with its failure messages', async () => {
        mutate.mockResolvedValue({
            savePriceListEntryChanges: {
                saved: false,
                entries: [],
                failures: [{ kind: 'UPSERT', index: 0, code: 'INVALID_ENTRY', message: 'Invalid price' }],
            },
        });

        await act(async () => {
            await expect(
                result.saveEntry({ productVariantId: 'v1', type: 'FIXED_PRICE', price: -1 }),
            ).rejects.toThrow('Invalid price');
        });
        expect(toast.error).toHaveBeenCalledWith(expect.any(String), { description: 'Invalid price' });
        expect(toast.success).not.toHaveBeenCalled();
    });
});
