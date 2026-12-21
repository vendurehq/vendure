import { VariablesOf } from '@/vdb/graphql/graphql.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { toast } from 'sonner';

import {
    DuplicatableList,
    duplicateCurrencies,
    duplicateInCurrencyInput,
    PriceListOwner,
} from '../../../../common/prices/price-list-input.js';
import { validateStoreSearch } from '../../../../common/store-search.js';
import { createPriceListDocument } from '../price-lists.graphql.js';

import { usePriceListMarkets } from './use-price-list-markets.js';

/**
 * "Duplicate in another currency": creates a copy of the list in a currency of its owner's
 * Markets, with its targets, priority, validity and settings but no entries, and opens it.
 */
export function useDuplicatePriceList(
    list: (DuplicatableList & { owner?: PriceListOwner | null }) | undefined,
) {
    const { t } = useLingui();
    const navigate = useNavigate();
    // The copy is created in the page's scope, and opens in it
    const scopedApi = useScopedApi();
    const { store } = validateStoreSearch(useSearch({ strict: false }));
    const { markets, currencies } = usePriceListMarkets(list?.owner);
    const mutation = useMutation({
        mutationFn: (currencyCode: string) =>
            scopedApi.mutate(createPriceListDocument, {
                input: duplicateInCurrencyInput(list!, currencyCode, markets) as VariablesOf<
                    typeof createPriceListDocument
                >['input'],
            }),
        onSuccess: async data => {
            toast.success(t`Created a copy of the price list`);
            await navigate({
                to: '/price-lists/$id',
                params: { id: data.createPriceList.id },
                search: store ? { store } : {},
            });
        },
        onError: error => {
            toast.error(t`Failed to copy the price list`, {
                description: error instanceof Error ? error.message : undefined,
            });
        },
    });
    return {
        currencies: list ? duplicateCurrencies(list.currencyCode, currencies) : [],
        duplicate: mutation.mutate,
        isPending: mutation.isPending,
    };
}
