import { ColumnDefWithMetaDependencies } from '@/vdb/components/shared/paginated-list-data-table.js';
import { api } from '@/vdb/graphql/api.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { getScopeKey } from '@/vdb/utils/scope.js';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { searchPurchasableVariantIdsDocument } from '../product-variants.graphql.js';
import {
    applyPurchasableVariantIds,
    getPurchasableFilterSelection,
    PURCHASABLE_FALSE_VALUE,
    PURCHASABLE_FILTER_ID,
    PURCHASABLE_TRUE_VALUE,
    stripPurchasableFilter,
} from '../utils/purchasable-filter.js';

const SEARCH_PAGE_SIZE = 1000;
const MAX_MATCHING_VARIANT_IDS = 10_000;

const hiddenColumn: ColumnDefWithMetaDependencies<any> = {
    header: '',
    cell: () => null,
    enableSorting: false,
    enableHiding: false,
    enableColumnFilter: false,
};

async function fetchPurchasableVariantIds(purchasable: boolean): Promise<string[]> {
    const ids: string[] = [];
    let skip = 0;
    let totalItems = Number.POSITIVE_INFINITY;

    while (ids.length < totalItems && ids.length < MAX_MATCHING_VARIANT_IDS) {
        const result = await api.query(searchPurchasableVariantIdsDocument, {
            input: {
                groupByProduct: false,
                purchasable,
                take: SEARCH_PAGE_SIZE,
                skip,
            },
        });
        totalItems = result.search.totalItems;
        const pageItems = result.search.items;
        if (pageItems.length === 0) {
            break;
        }
        for (const item of pageItems) {
            ids.push(item.productVariantId);
        }
        skip += pageItems.length;
    }

    return ids;
}

/**
 * Provides the Purchasable faceted filter for the Product Variants list page.
 * Shown in Store scopes (where variants have a Market and purchasable status); hidden and
 * stripped in Global and Seller-without-Store scopes.
 */
export function usePurchasableVariantFilter(pageId: string) {
    const { t } = useLingui();
    const { scope, store } = useScope();
    const { settings } = useUserSettings();
    const hasNoStore = scope?.kind === 'GLOBAL' || !store;
    const scopeKey = getScopeKey(scope);

    const columnFilters = settings.tableSettings?.[pageId]?.columnFilters;
    const purchasableSelection = hasNoStore ? undefined : getPurchasableFilterSelection(columnFilters);

    const { data: matchingVariantIds } = useQuery({
        queryKey: ['purchasableVariantIds', scopeKey, purchasableSelection],
        queryFn: () => fetchPurchasableVariantIds(purchasableSelection as boolean),
        enabled: !hasNoStore && purchasableSelection !== undefined,
        placeholderData: undefined,
    });

    return useMemo(() => {
        const facetedFilter = {
            title: t`Purchasable`,
            options: [
                { label: t`Purchasable`, value: PURCHASABLE_TRUE_VALUE },
                { label: t`Not purchasable`, value: PURCHASABLE_FALSE_VALUE },
            ],
        };
        return {
            additionalColumns: (hasNoStore ? {} : { [PURCHASABLE_FILTER_ID]: hiddenColumn }) as Record<
                string,
                ColumnDefWithMetaDependencies<any>
            >,
            facetedFilters: hasNoStore ? {} : { [PURCHASABLE_FILTER_ID]: facetedFilter },
            transformVariables: <V,>(variables: V): V => {
                if (hasNoStore || purchasableSelection === undefined) {
                    return stripPurchasableFilter(variables);
                }
                return applyPurchasableVariantIds(variables, matchingVariantIds);
            },
            transformQueryKey: (queryKey: any[]) => [
                ...queryKey,
                hasNoStore ? 'no-store' : scopeKey,
                purchasableSelection,
                matchingVariantIds,
            ],
        };
    }, [t, hasNoStore, scopeKey, purchasableSelection, matchingVariantIds]);
}
