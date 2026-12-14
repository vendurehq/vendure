import { api } from '@/vdb/graphql/api.js';
import { VariablesOf } from '@/vdb/graphql/graphql.js';
import { useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';

import { createPriceListDocument } from '../price-lists.graphql.js';
import {
    DuplicatableList,
    duplicateCurrencies,
    duplicateInCurrencyInput,
    PriceListOwner,
} from '../utils/price-list-input.js';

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
    const { markets, currencyMarkets } = usePriceListMarkets(list?.owner);
    const mutation = useMutation({
        mutationFn: (currencyCode: string) =>
            api.mutate(createPriceListDocument, {
                input: duplicateInCurrencyInput(list!, currencyCode, markets) as VariablesOf<
                    typeof createPriceListDocument
                >['input'],
            }),
        onSuccess: async data => {
            toast.success(t`Created a copy of the price list`);
            await navigate({ to: '/price-lists/$id', params: { id: data.createPriceList.id } });
        },
        onError: error => {
            toast.error(t`Failed to copy the price list`, {
                description: error instanceof Error ? error.message : undefined,
            });
        },
    });
    return {
        currencies: list ? duplicateCurrencies(list.currencyCode, currencyMarkets) : [],
        duplicate: mutation.mutate,
        isPending: mutation.isPending,
    };
}
