import { api } from '@/vdb/graphql/api.js';
import { useLingui } from '@lingui/react/macro';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { deletePriceListEntriesDocument, upsertPriceListEntriesDocument } from '../price-lists.graphql.js';
import { PriceListEntryFormValue, toEntryInput } from '../utils/price-list-input.js';

/** The prefix of the entries table's query key, so that saving an entry refreshes it. */
export function priceListEntriesQueryKey(priceListId: string) {
    return ['priceListEntries', priceListId];
}

/**
 * Saves and deletes the entries of a list, and refreshes its entries table.
 */
export function usePriceListEntries(priceListId: string) {
    const { t } = useLingui();
    const queryClient = useQueryClient();
    const refresh = () => queryClient.invalidateQueries({ queryKey: priceListEntriesQueryKey(priceListId) });

    const upsert = useMutation({
        mutationFn: (entry: PriceListEntryFormValue) =>
            api.mutate(upsertPriceListEntriesDocument, { priceListId, entries: [toEntryInput(entry)] }),
        onSuccess: async () => {
            toast.success(t`Saved the price`);
            await refresh();
        },
        onError: error => {
            toast.error(t`Failed to save the price`, {
                description: error instanceof Error ? error.message : undefined,
            });
        },
    });

    const remove = useMutation({
        mutationFn: (ids: string[]) => api.mutate(deletePriceListEntriesDocument, { priceListId, ids }),
        onSuccess: async () => {
            toast.success(t`Deleted the price`);
            await refresh();
        },
        onError: error => {
            toast.error(t`Failed to delete the price`, {
                description: error instanceof Error ? error.message : undefined,
            });
        },
    });

    return {
        saveEntry: upsert.mutateAsync,
        isSaving: upsert.isPending,
        deleteEntries: remove.mutate,
        isDeleting: remove.isPending,
    };
}
