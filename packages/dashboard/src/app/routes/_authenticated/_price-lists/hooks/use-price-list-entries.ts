import { api } from '@/vdb/graphql/api.js';
import { useLingui } from '@lingui/react/macro';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { VariablesOf } from 'gql.tada';
import { toast } from 'sonner';

import { savePriceListEntryChangesDocument } from '../price-lists.graphql.js';
import { PriceListEntryFormValue, toEntryInput } from '../utils/price-list-input.js';

/** The prefix of the entries table's query key, so that saving an entry refreshes it. */
export function priceListEntriesQueryKey(priceListId: string) {
    return ['priceListEntries', priceListId];
}

/** An entry of a list, as its variant and minimum quantity identify it. */
export interface PriceListEntryCell {
    productVariantId: string;
    minQuantity: number;
}

type EntryChangesInput = VariablesOf<typeof savePriceListEntryChangesDocument>['input'];

/**
 * Saves the changes, and throws with the failure messages if the server saved none of them.
 * A change states no entry it is based on, so it replaces or removes whatever entry the list holds.
 */
async function saveEntryChanges(input: EntryChangesInput) {
    const { savePriceListEntryChanges } = await api.mutate(savePriceListEntryChangesDocument, { input });
    if (!savePriceListEntryChanges.saved) {
        throw new Error(savePriceListEntryChanges.failures.map(failure => failure.message).join('\n'));
    }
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
            saveEntryChanges({ upserts: [{ priceListId, entry: toEntryInput(entry) }] }),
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
        mutationFn: (entries: PriceListEntryCell[]) =>
            saveEntryChanges({ removals: entries.map(entry => ({ priceListId, ...entry })) }),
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
