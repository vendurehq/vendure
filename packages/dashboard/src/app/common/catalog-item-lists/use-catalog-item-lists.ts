import { api } from '@/vdb/graphql/api.js';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

import {
    CATALOG_NAMES_CHUNK_SIZE,
    CatalogItemKind,
    CatalogItemsInput,
    fetchInChunks,
    toCatalogItemsInput,
} from './catalog-item-ids.js';
import { catalogProductNamesDocument, catalogVariantNamesDocument } from './catalog-item-lists.graphql.js';

export interface CatalogItem {
    id: string;
    /** The name of the Product or ProductVariant, or undefined when it can't be read. */
    name?: string;
    sku?: string;
}

export interface CatalogItemListsOptions {
    /**
     * The Store whose catalog the items come from, such as the Store of the Market. The names
     * and the picker are read in that Store, whatever the active scope.
     */
    storeId: string;
    productIds: readonly string[];
    variantIds: readonly string[];
    /** Adds Products or ProductVariants to the list. */
    add: (input: CatalogItemsInput) => Promise<unknown>;
    /** Removes Products or ProductVariants from the list. */
    remove: (input: CatalogItemsInput) => Promise<unknown>;
    /** Runs after the list changed, for example to refetch the entity. */
    onChanged?: () => void;
}

/**
 * The request headers which read the catalog of a Store, whatever the active scope.
 */
export function useStoreCatalogHeaders(storeId: string): Record<string, string> {
    return useMemo(() => ({ [uiConfig.api.storeHeaderKey]: storeId }), [storeId]);
}

/**
 * The state of a list of Products and ProductVariants by id, such as a Market's exclusions or a
 * SalesChannel's assortment: the names of the items, and adding and removing one.
 */
export function useCatalogItemLists({
    storeId,
    productIds,
    variantIds,
    add,
    remove,
    onChanged,
}: CatalogItemListsOptions) {
    const headers = useStoreCatalogHeaders(storeId);
    const productNames = useQuery({
        queryKey: ['catalogProductNames', storeId, productIds],
        queryFn: () =>
            fetchInChunks(productIds, CATALOG_NAMES_CHUNK_SIZE, async ids => {
                const result = await api.query(
                    catalogProductNamesDocument,
                    { ids, take: ids.length },
                    headers,
                );
                return result.products.items;
            }),
        enabled: productIds.length > 0,
        placeholderData: undefined,
    });
    const variantNames = useQuery({
        queryKey: ['catalogVariantNames', storeId, variantIds],
        queryFn: () =>
            fetchInChunks(variantIds, CATALOG_NAMES_CHUNK_SIZE, async ids => {
                const result = await api.query(
                    catalogVariantNamesDocument,
                    { ids, take: ids.length },
                    headers,
                );
                return result.productVariants.items;
            }),
        enabled: variantIds.length > 0,
        placeholderData: undefined,
    });

    const productsById = useMemo(
        () => new Map((productNames.data ?? []).map(item => [item.id, item])),
        [productNames.data],
    );
    const variantsById = useMemo(
        () => new Map((variantNames.data ?? []).map(item => [item.id, item])),
        [variantNames.data],
    );
    const products: CatalogItem[] = productIds.map(id => ({ id, name: productsById.get(id)?.name }));
    const variants: CatalogItem[] = variantIds.map(id => {
        const variant = variantsById.get(id);
        return { id, name: variant?.name, sku: variant?.sku };
    });

    const change = useMutation({
        mutationFn: ({ kind, id, action }: { kind: CatalogItemKind; id: string; action: 'add' | 'remove' }) =>
            (action === 'add' ? add : remove)(toCatalogItemsInput(kind, [id])),
        onSuccess: () => onChanged?.(),
    });

    return {
        products,
        variants,
        isSaving: change.isPending,
        addItem: (kind: CatalogItemKind, id: string) => change.mutateAsync({ kind, id, action: 'add' }),
        removeItem: (kind: CatalogItemKind, id: string) => change.mutateAsync({ kind, id, action: 'remove' }),
    };
}
