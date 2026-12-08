import { api } from '@/vdb/graphql/api.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { getScopeKey } from '@/vdb/utils/scope.js';
import { useQuery } from '@tanstack/react-query';
import { useDebounce } from '@uidotdev/usehooks';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    productsByIdsDocument,
    searchProductsDocument,
    variantsByIdsDocument,
} from './product-multi-selector.graphql.js';

export type SearchItem = {
    enabled: boolean;
    productId: string;
    productName: string;
    slug: string;
    storeIds: string[];
    productAsset?: { id: string; preview: string } | null;
    productVariantId: string;
    productVariantName: string;
    productVariantAsset?: { id: string; preview: string } | null;
    sku: string;
};

// The admin list-query limit (adminListQueryLimit) is 1000; passing more throws.
const MAX_SELECTION_FETCH = 1000;

/** Maps `products` results to the SearchItem shape used by the selector UI. */
export function mapProductsToSearchItems(
    items: Array<{
        id: string;
        name: string;
        slug: string;
        featuredAsset?: { id: string; preview: string } | null;
    }>,
): SearchItem[] {
    return items.map(item => ({
        enabled: true,
        productId: item.id,
        productName: item.name,
        slug: item.slug,
        storeIds: [],
        productAsset: item.featuredAsset ?? null,
        productVariantId: '',
        productVariantName: '',
        productVariantAsset: null,
        sku: '',
    }));
}

/** Maps `productVariants` results to the SearchItem shape used by the selector UI. */
export function mapVariantsToSearchItems(
    items: Array<{
        id: string;
        name: string;
        sku: string;
        featuredAsset?: { id: string; preview: string } | null;
    }>,
): SearchItem[] {
    return items.map(item => ({
        enabled: true,
        productId: '',
        productName: '',
        slug: '',
        storeIds: [],
        productAsset: null,
        productVariantId: item.id,
        productVariantName: item.name,
        productVariantAsset: item.featuredAsset ?? null,
        sku: item.sku,
    }));
}

export interface UseProductMultiSelectorOptions {
    mode: 'product' | 'variant';
    initialSelectionIds: string[];
    onSelectionChange: (selectedIds: string[]) => void;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

export function useProductMultiSelector({
    mode,
    initialSelectionIds,
    onSelectionChange,
    open,
    onOpenChange,
}: Readonly<UseProductMultiSelectorOptions>) {
    const { scope } = useScope();
    const scopeKey = getScopeKey(scope);
    const [searchTerm, setSearchTerm] = useState('');
    const [selectedItems, setSelectedItems] = useState<SearchItem[]>([]);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

    const debouncedSearchTerm = useDebounce(searchTerm, 300);

    const searchInput = useMemo(
        () => ({
            term: debouncedSearchTerm,
            groupByProduct: mode === 'product',
            take: 50,
            skip: 0,
        }),
        [debouncedSearchTerm, mode],
    );

    const { data: searchData, isLoading } = useQuery({
        queryKey: ['searchProducts', scopeKey, searchInput],
        queryFn: () => api.query(searchProductsDocument, { input: searchInput }),
        enabled: open,
    });

    const items: SearchItem[] = searchData?.search.items ?? [];

    // Fetch the full set of selected items by ID when the dialog opens, so the
    // selection panel shows all of them — not just those that happen to appear
    // in the (capped) search results. See #4832.
    const { data: selectedItemsData, isFetching: isFetchingSelected } = useQuery({
        queryKey: ['productMultiSelectorSelected', scopeKey, mode, initialSelectionIds],
        queryFn: async () => {
            const take = Math.min(initialSelectionIds.length, MAX_SELECTION_FETCH);
            if (mode === 'product') {
                const result = await api.query(productsByIdsDocument, { ids: initialSelectionIds, take });
                return mapProductsToSearchItems(result.products.items);
            }
            const result = await api.query(variantsByIdsDocument, { ids: initialSelectionIds, take });
            return mapVariantsToSearchItems(result.productVariants.items);
        },
        enabled: open && initialSelectionIds.length > 0,
        // The query key carries the selection identity; never show a previous
        // selection's data as placeholder (the global default is keepPreviousData).
        placeholderData: undefined,
    });

    const getItemId = useCallback(
        (item: SearchItem): string => {
            return mode === 'product' ? item.productId : item.productVariantId;
        },
        [mode],
    );

    const getItemName = useCallback(
        (item: SearchItem): string => {
            return mode === 'product' ? item.productName : item.productVariantName;
        },
        [mode],
    );

    const toggleSelection = useCallback(
        (item: SearchItem) => {
            const itemId = getItemId(item);
            const newSelectedIds = new Set(selectedIds);
            const newSelectedItems = [...selectedItems];

            if (selectedIds.has(itemId)) {
                newSelectedIds.delete(itemId);
                const index = newSelectedItems.findIndex(selected => getItemId(selected) === itemId);
                if (index >= 0) {
                    newSelectedItems.splice(index, 1);
                }
            } else {
                newSelectedIds.add(itemId);
                newSelectedItems.push(item);
            }

            setSelectedIds(newSelectedIds);
            setSelectedItems(newSelectedItems);
        },
        [selectedIds, selectedItems, getItemId],
    );

    const clearSelection = useCallback(() => {
        setSelectedIds(new Set());
        setSelectedItems([]);
    }, []);

    const handleSelect = useCallback(() => {
        onSelectionChange(Array.from(selectedIds));
        onOpenChange(false);
    }, [selectedIds, onSelectionChange, onOpenChange]);

    // Tracks whether we've already hydrated the selection from the by-ID fetch
    // for the current open, so a late response can't clobber the user's edits.
    const hydratedRef = useRef(false);

    // Seed selection state from the saved IDs each time the dialog opens, and
    // clear any stale item objects / search term left from a previous session.
    useEffect(() => {
        if (open) {
            setSelectedIds(new Set(initialSelectionIds));
            setSelectedItems([]);
            setSearchTerm('');
            hydratedRef.current = false;
        }
    }, [open, initialSelectionIds]);

    // Hydrate the panel + selection from the by-ID fetch exactly once per open.
    // selectedIds is reconciled down to the resolved items so the count always
    // matches the panel: saved IDs that no longer resolve (deleted, or outside
    // the active scope) are dropped rather than counted but left unshown and unremovable.
    useEffect(() => {
        if (open && !hydratedRef.current && selectedItemsData) {
            hydratedRef.current = true;
            setSelectedItems(selectedItemsData);
            setSelectedIds(new Set(selectedItemsData.map(getItemId)));
        }
    }, [open, selectedItemsData, getItemId]);

    return {
        searchTerm,
        setSearchTerm,
        items,
        isLoading,
        selectedItems,
        selectedIds,
        isFetchingSelected,
        getItemId,
        getItemName,
        toggleSelection,
        clearSelection,
        handleSelect,
    };
}
