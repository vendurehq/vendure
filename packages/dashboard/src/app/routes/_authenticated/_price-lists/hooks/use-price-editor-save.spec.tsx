import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.hoisted(() => vi.fn());
const mutate = vi.hoisted(() => vi.fn());
const hasPermissions = vi.hoisted(() => vi.fn());

vi.mock('@/vdb/graphql/api.js', () => ({ api: { query, mutate }, WITHOUT_SCOPE_HEADERS: { global: '1' } }));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({ hasPermissions, hasGlobalPermissions: hasPermissions }),
}));
vi.mock('@/vdb/hooks/use-server-config.js', () => ({
    useServerConfig: () => ({ moneyStrategyPrecision: 2 }),
}));

import type { VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';
import {
    priceEditorVariantsDocument,
    validatePriceEditorChangesDocument,
} from '../components/price-editor/price-editor.graphql.js';
import { cellKey, draftOf } from '../utils/price-editor-drafts.js';

import { usePriceEditorSave } from './use-price-editor-save.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Save = ReturnType<typeof usePriceEditorSave>;
type Variables = Record<string, any>;

const list: VariantPriceList = {
    id: 'contract',
    name: 'Contract',
    code: 'contract',
    currencyCode: 'EUR',
    createdAt: '',
    updatedAt: '',
    owner: { kind: 'STORE', storeId: 'eu', sellerId: null },
    isBase: false,
    marketIds: [],
    priority: 0,
    pricesIncludeTax: null,
    targets: [{ type: 'public', targetId: null }],
    enabled: true,
    validFrom: null,
    validUntil: null,
    percentageAdjustment: null,
};
const read = {
    id: 'e',
    updatedAt: '2026-12-01T10:00:00.000Z',
    type: 'FIXED_PRICE' as const,
    price: 100,
    percentage: null,
};
const variantIds = Array.from({ length: 60 }, (_, index) => `v${index + 1}`);

function draft(variantId: string, value = '12.50') {
    const cell = {
        key: cellKey(list.id, variantId),
        list,
        variant: { id: variantId, name: variantId, storeIds: [] },
        minQuantity: 1,
        read,
    };
    return draftOf(cell, { kind: 'set', type: 'FIXED_PRICE', value }, 2)!;
}

const stale = { kind: 'UPSERT', index: 0, code: 'ENTRY_CHANGED', message: 'Changed' };

function Harness({ onResult }: Readonly<{ onResult: (save: Save) => void }>) {
    onResult(usePriceEditorSave({ kind: 'GLOBAL' } as Parameters<typeof usePriceEditorSave>[0], {}));
    return null;
}

describe('usePriceEditorSave()', () => {
    let root: ReturnType<typeof createRoot>;
    let queryClient: QueryClient;
    let result: Save;
    const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

    beforeEach(async () => {
        root = createRoot(document.createElement('div'));
        queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        query.mockReset();
        mutate.mockReset();
        hasPermissions.mockReset().mockReturnValue(true);
        await act(async () => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <QueryClientProvider client={queryClient}>
                        <Harness
                            onResult={save => {
                                result = save;
                            }}
                        />
                    </QueryClientProvider>
                </I18nProvider>,
            );
        });
    });

    afterEach(() => {
        act(() => root.unmount());
        queryClient.clear();
    });

    async function editAll() {
        await act(async () => {
            result.apply(variantIds.map(id => ({ key: cellKey(list.id, id), draft: draft(id) })));
        });
    }

    /** Answers each check, and fails the check of the part whose first upsert is `failVariant`. */
    function check(failVariant?: string) {
        query.mockImplementation(async (document: unknown, variables: Variables) => {
            if (document !== validatePriceEditorChangesDocument) {
                throw new Error('An unexpected query');
            }
            const failed = variables.input.upserts[0].entry.productVariantId === failVariant;
            return { validatePriceListEntryChanges: { valid: !failed, failures: failed ? [stale] : [] } };
        });
    }

    it('saves 60 prices in two parts of at most 50, and checks both parts first', async () => {
        check();
        mutate.mockImplementation(async (_document: unknown, variables: Variables) => ({
            savePriceListEntryChanges: {
                saved: true,
                entries: variables.input.upserts.map(() => read),
                failures: [],
            },
        }));
        await editAll();
        expect(result.parts).toBe(2);

        await act(async () => {
            await result.save();
        });

        const order = [...query.mock.invocationCallOrder, ...mutate.mock.invocationCallOrder];
        expect(query).toHaveBeenCalledTimes(2);
        expect(mutate).toHaveBeenCalledTimes(2);
        expect(Math.max(...query.mock.invocationCallOrder)).toBeLessThan(
            Math.min(...mutate.mock.invocationCallOrder),
        );
        expect(order).toHaveLength(4);
        expect(mutate.mock.calls.map(([, variables]) => variables.input.upserts.length)).toEqual([50, 10]);
        expect(mutate.mock.calls[0][2]).toEqual({ global: '1' });
        expect(result.drafts.size).toBe(0);
        expect(result.outcome).toBeUndefined();
    });

    it('saves nothing when a check fails, and marks the cell that failed', async () => {
        check('v51');
        await editAll();

        await act(async () => {
            await result.save();
        });

        expect(mutate).not.toHaveBeenCalled();
        expect(result.drafts.size).toBe(60);
        expect(result.failures.get(cellKey(list.id, 'v51'))).toEqual({
            message: 'Changed by someone else since you opened it',
            stale: true,
        });
        expect(result.outcome).toMatchObject({ saved: 0, total: 60, stale: true });
    });

    it('stops at the first part that fails, and keeps the parts before it saved', async () => {
        check();
        mutate
            .mockResolvedValueOnce({ savePriceListEntryChanges: { saved: true, entries: [], failures: [] } })
            .mockResolvedValueOnce({
                savePriceListEntryChanges: { saved: false, entries: [], failures: [stale] },
            });
        await editAll();

        await act(async () => {
            await result.save();
        });

        expect(result.drafts.size).toBe(10);
        expect(result.failures.get(cellKey(list.id, 'v51'))?.stale).toBe(true);
        expect(result.failures.get(cellKey(list.id, 'v52'))?.message).toBe(
            'Another price in this part failed.',
        );
        expect(result.outcome).toMatchObject({ saved: 50, total: 60, stale: true });
    });

    it('puts the drafts that failed as stale over the entries stored now', async () => {
        check('v1');
        await editAll();
        await act(async () => {
            await result.save();
        });
        const newer = { ...read, id: 'e2', updatedAt: '2026-12-02T10:00:00.000Z' };
        query.mockImplementation(async (document: unknown, variables: Variables) => {
            expect(document).toBe(priceEditorVariantsDocument);
            expect(variables.options.filter.id.in).toEqual(['v1']);
            return {
                productVariants: {
                    items: [
                        {
                            id: 'v1',
                            priceListEntries: { items: [{ ...newer, minQuantity: 1, priceListId: list.id }] },
                        },
                    ],
                },
            };
        });

        await act(async () => {
            await result.reload();
        });

        expect(result.drafts.get(cellKey(list.id, 'v1'))?.read).toEqual(newer);
        expect(result.failures.size).toBe(0);
        expect(result.outcome?.stale).toBe(false);
    });

    // #6458 review — a failed read keeps the drafts and their errors, and a retry reads them again
    it('keeps the drafts when the changed prices can not be read again, and reads them on retry', async () => {
        check('v1');
        await editAll();
        await act(async () => {
            await result.save();
        });
        query.mockRejectedValueOnce(new Error('Failed to fetch'));

        await act(async () => {
            await result.reload();
        });

        expect(result.drafts.size).toBe(60);
        expect(result.drafts.get(cellKey(list.id, 'v1'))?.read).toEqual(read);
        expect(result.failures.get(cellKey(list.id, 'v1'))?.stale).toBe(true);
        expect(result.outcome).toMatchObject({
            stale: true,
            reloadError: 'Could not read the changed prices again. Your changes are kept.',
        });
        expect(result.reloading).toBe(false);

        const newer = { ...read, id: 'e2', updatedAt: '2026-12-02T10:00:00.000Z' };
        query.mockResolvedValueOnce({
            productVariants: {
                items: [
                    {
                        id: 'v1',
                        priceListEntries: { items: [{ ...newer, minQuantity: 1, priceListId: list.id }] },
                    },
                ],
            },
        });
        await act(async () => {
            await result.reload();
        });

        expect(result.drafts.get(cellKey(list.id, 'v1'))?.read).toEqual(newer);
        expect(result.failures.size).toBe(0);
        expect(result.outcome).toMatchObject({ stale: false, reloadError: undefined });
    });

    // #6458 review — a lost connection while saving keeps the parts before it saved and the rest as drafts
    it('keeps the saved part and the drafts of the rest when a save request fails outright', async () => {
        check();
        mutate
            .mockResolvedValueOnce({ savePriceListEntryChanges: { saved: true, entries: [], failures: [] } })
            .mockRejectedValueOnce(new Error('Failed to fetch'));
        await editAll();

        await act(async () => {
            await result.save();
        });

        expect(mutate).toHaveBeenCalledTimes(2);
        expect(result.drafts.size).toBe(10);
        expect(result.drafts.has(cellKey(list.id, 'v51'))).toBe(true);
        expect(result.drafts.has(cellKey(list.id, 'v50'))).toBe(false);
        expect(result.outcome).toMatchObject({
            saved: 50,
            total: 60,
            stale: false,
            error: 'Failed to fetch',
        });
        expect(result.progress).toBeUndefined();
    });

    it('leaves a list read-only for a role that can not change price lists', () => {
        hasPermissions.mockReturnValue(false);
        act(() => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <QueryClientProvider client={queryClient}>
                        <Harness
                            onResult={save => {
                                result = save;
                            }}
                        />
                    </QueryClientProvider>
                </I18nProvider>,
            );
        });
        expect(result.canEdit(list)).toBe(false);
    });
});
