import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mutate = vi.hoisted(() => vi.fn());
const query = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('@/vdb/graphql/api.js', () => ({ api: { mutate, query } }));
vi.mock('sonner', () => ({ toast }));

import {
    priceListEntriesDocument,
    savePriceListEntryChangesDocument,
} from '../../routes/_authenticated/_price-lists/price-lists.graphql.js';

import { usePriceListEntries } from './use-price-list-entries.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Entries = ReturnType<typeof usePriceListEntries>;

const stored = {
    id: 'e1',
    updatedAt: '2026-12-01T10:00:00.000Z',
    productVariantId: 'v1',
    minQuantity: 5,
    type: 'FIXED_PRICE' as const,
    price: 1250,
    percentage: null,
};

function refused(code: string, message: string, kind = 'UPSERT') {
    return {
        savePriceListEntryChanges: {
            saved: false,
            entries: [],
            failures: [{ kind, index: 0, code, message }],
        },
    };
}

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
        query.mockReset();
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

    it('saves an edit based on the entry it was read from', async () => {
        mutate.mockResolvedValue({ savePriceListEntryChanges: { saved: true, entries: [], failures: [] } });
        let saved: unknown;
        await act(async () => {
            saved = await result.saveEntry({
                entry: { productVariantId: 'v1', type: 'FIXED_PRICE', price: 1400, minQuantity: 5 },
                basedOn: stored,
            });
        });

        expect(saved).toEqual({ status: 'saved' });
        expect(mutate).toHaveBeenCalledWith(savePriceListEntryChangesDocument, {
            input: {
                upserts: [
                    {
                        priceListId: 'list-1',
                        entry: { productVariantId: 'v1', type: 'FIXED_PRICE', price: 1400, minQuantity: 5 },
                        expected: {
                            exists: true,
                            id: 'e1',
                            updatedAt: '2026-12-01T10:00:00.000Z',
                            type: 'FIXED_PRICE',
                            price: 1250,
                        },
                    },
                ],
            },
        });
        expect(toast.success).toHaveBeenCalled();
    });

    it('adds an entry only to a cell which holds none', async () => {
        mutate.mockResolvedValue({ savePriceListEntryChanges: { saved: true, entries: [], failures: [] } });
        await act(() =>
            result.saveEntry({
                entry: { productVariantId: 'v1', type: 'FIXED_PRICE', price: 1250, minQuantity: 5 },
            }),
        );

        expect(mutate.mock.calls[0][1].input.upserts[0].expected).toEqual({ exists: false });
    });

    it('returns the current entry when another admin changed it since it was read', async () => {
        const current = { ...stored, updatedAt: '2026-12-01T11:00:00.000Z', price: 1500 };
        mutate.mockResolvedValue(refused('ENTRY_CHANGED', 'The entry has changed'));
        query.mockResolvedValue({ priceListEntries: { items: [current], totalItems: 1 } });
        const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
        let saved: unknown;
        await act(async () => {
            saved = await result.saveEntry({
                entry: { productVariantId: 'v1', type: 'FIXED_PRICE', price: 1400, minQuantity: 5 },
                basedOn: stored,
            });
        });

        expect(saved).toEqual({ status: 'conflict', current });
        expect(query).toHaveBeenCalledWith(priceListEntriesDocument, {
            priceListId: 'list-1',
            options: { filter: { productVariantId: { eq: 'v1' }, minQuantity: { eq: 5 } }, take: 1 },
        });
        expect(invalidate).toHaveBeenCalledWith({ queryKey: ['priceListEntries', 'list-1'] });
        expect(toast.error).not.toHaveBeenCalled();
        expect(toast.success).not.toHaveBeenCalled();
    });

    it('returns no current entry when another admin removed it since it was read', async () => {
        mutate.mockResolvedValue(refused('ENTRY_MISSING', 'The entry does not exist'));
        query.mockResolvedValue({ priceListEntries: { items: [], totalItems: 0 } });
        let saved: unknown;
        await act(async () => {
            saved = await result.saveEntry({
                entry: { productVariantId: 'v1', type: 'FIXED_PRICE', price: 1400, minQuantity: 5 },
                basedOn: stored,
            });
        });

        expect(saved).toEqual({ status: 'conflict', current: undefined });
    });

    it('reports a save which the server refused for another reason', async () => {
        mutate.mockResolvedValue(refused('INVALID_ENTRY', 'Invalid price'));
        let saved: unknown;
        await act(async () => {
            saved = await result.saveEntry({
                entry: { productVariantId: 'v1', type: 'FIXED_PRICE', price: -1 },
            });
        });

        expect(saved).toEqual({ status: 'failed' });
        expect(query).not.toHaveBeenCalled();
        expect(toast.error).toHaveBeenCalledWith(expect.any(String), { description: 'Invalid price' });
        expect(toast.success).not.toHaveBeenCalled();
    });

    it('removes entries based on the entries the table read', async () => {
        mutate.mockResolvedValue({ savePriceListEntryChanges: { saved: true, entries: [], failures: [] } });
        await act(async () => {
            result.deleteEntries([stored]);
        });

        expect(mutate).toHaveBeenCalledWith(savePriceListEntryChangesDocument, {
            input: {
                removals: [
                    {
                        priceListId: 'list-1',
                        productVariantId: 'v1',
                        minQuantity: 5,
                        expected: {
                            exists: true,
                            id: 'e1',
                            updatedAt: '2026-12-01T10:00:00.000Z',
                            type: 'FIXED_PRICE',
                            price: 1250,
                        },
                    },
                ],
            },
        });
        expect(toast.success).toHaveBeenCalled();
    });

    it('keeps an entry which another admin changed since the table read it, and says so', async () => {
        mutate.mockResolvedValue(refused('ENTRY_CHANGED', 'The entry has changed', 'REMOVAL'));
        const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
        await act(async () => {
            result.deleteEntries([stored]);
        });

        expect(toast.success).not.toHaveBeenCalled();
        expect(toast.error).toHaveBeenCalledWith(expect.any(String), {
            description: expect.stringContaining('Someone else changed or removed it'),
        });
        expect(invalidate).toHaveBeenCalledWith({ queryKey: ['priceListEntries', 'list-1'] });
    });
});
