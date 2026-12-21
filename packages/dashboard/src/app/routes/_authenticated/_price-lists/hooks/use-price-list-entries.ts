import { api } from '@/vdb/graphql/api.js';
import { useLingui } from '@lingui/react/macro';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { VariablesOf } from 'gql.tada';
import { toast } from 'sonner';

import { expectation, isStaleFailure } from '../../_product-variants/components/market-price/market-price.js';
import type { EntryRead } from '../../_product-variants/utils/variant-prices.js';
import { priceListEntriesDocument, savePriceListEntryChangesDocument } from '../price-lists.graphql.js';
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

/** What a change states about the entry it is based on. */
export type PriceListEntryRead = EntryRead;

/** An entry of a list as the table read it. */
export type StoredPriceListEntry = PriceListEntryCell & EntryRead;

export interface SaveEntryVariables {
    entry: PriceListEntryFormValue;
    /** The entry the edit is based on; undefined when the admin adds a price to an empty cell. */
    basedOn?: EntryRead;
}

/**
 * `conflict` means another admin changed the cell since it was read: `current` is the entry it
 * holds now, or undefined if it holds none, and a save based on `current` replaces it. `failed`
 * means the server refused the save for another reason, which a toast reports.
 */
export type SaveEntryResult =
    | { status: 'saved' }
    | { status: 'conflict'; current?: EntryRead }
    | { status: 'failed' };

type EntryChangesInput = VariablesOf<typeof savePriceListEntryChangesDocument>['input'];

/** Thrown when another admin changed or removed an entry since the table read it. */
class StaleEntryError extends Error {}

/**
 * Saves the changes. Throws `StaleEntryError` if another admin changed an entry since it was read,
 * and an error with the failure messages if the server saved none of the changes for another reason.
 */
async function saveEntryChanges(input: EntryChangesInput) {
    const { savePriceListEntryChanges } = await api.mutate(savePriceListEntryChangesDocument, { input });
    if (savePriceListEntryChanges.saved) {
        return;
    }
    const { failures } = savePriceListEntryChanges;
    if (failures.some(isStaleFailure)) {
        throw new StaleEntryError(failures.map(failure => failure.message).join('\n'));
    }
    throw new Error(failures.map(failure => failure.message).join('\n'));
}

/**
 * Saves and deletes the entries of a list, and refreshes its entries table. Every change states
 * the entry it is based on, so an edit or delete never overwrites what another admin saved since.
 */
export function usePriceListEntries(priceListId: string) {
    const { t } = useLingui();
    const queryClient = useQueryClient();
    const refresh = () => queryClient.invalidateQueries({ queryKey: priceListEntriesQueryKey(priceListId) });

    const currentEntry = async ({ productVariantId, minQuantity }: PriceListEntryCell) => {
        const { priceListEntries } = await api.query(priceListEntriesDocument, {
            priceListId,
            options: {
                filter: { productVariantId: { eq: productVariantId }, minQuantity: { eq: minQuantity } },
                take: 1,
            },
        });
        return priceListEntries.items[0];
    };

    const upsert = useMutation({
        mutationFn: async ({ entry, basedOn }: SaveEntryVariables): Promise<SaveEntryResult> => {
            try {
                await saveEntryChanges({
                    upserts: [{ priceListId, entry: toEntryInput(entry), expected: expectation(basedOn) }],
                });
                return { status: 'saved' };
            } catch (error) {
                if (!(error instanceof StaleEntryError)) {
                    throw error;
                }
                const [current] = await Promise.all([
                    currentEntry({
                        productVariantId: entry.productVariantId,
                        minQuantity: entry.minQuantity || 1,
                    }),
                    refresh(),
                ]);
                return { status: 'conflict', current };
            }
        },
        onSuccess: async result => {
            if (result.status === 'saved') {
                toast.success(t`Saved the price`);
                await refresh();
            }
        },
        onError: error => {
            toast.error(t`Failed to save the price`, {
                description: error instanceof Error ? error.message : undefined,
            });
        },
    });

    const remove = useMutation({
        mutationFn: (entries: StoredPriceListEntry[]) =>
            saveEntryChanges({
                removals: entries.map(entry => ({
                    priceListId,
                    productVariantId: entry.productVariantId,
                    minQuantity: entry.minQuantity,
                    expected: expectation(entry),
                })),
            }),
        onSuccess: async () => {
            toast.success(t`Deleted the price`);
            await refresh();
        },
        onError: async error => {
            if (error instanceof StaleEntryError) {
                toast.error(t`Failed to delete the price`, {
                    description: t`Someone else changed or removed it while you were viewing it. Check the table and delete it again if needed.`,
                });
                await refresh();
                return;
            }
            toast.error(t`Failed to delete the price`, {
                description: error instanceof Error ? error.message : undefined,
            });
        },
    });

    return {
        saveEntry: (variables: SaveEntryVariables): Promise<SaveEntryResult> =>
            upsert.mutateAsync(variables).catch(() => ({ status: 'failed' })),
        isSaving: upsert.isPending,
        deleteEntries: remove.mutate,
        isDeleting: remove.isPending,
    };
}
