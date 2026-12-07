import { api } from '@/vdb/graphql/api.js';
import { useMutation, useQuery } from '@tanstack/react-query';

import { CatalogItemKind, CatalogItemsInput, toCatalogItemsInput } from './catalog-item-ids.js';
import { catalogProductNamesDocument, catalogVariantNamesDocument } from './catalog-item-lists.graphql.js';

export interface CatalogItem {
    id: string;
    /** The name of the Product or ProductVariant, or undefined when it can't be read. */
    name?: string;
    sku?: string;
}

export interface CatalogItemListsOptions {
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
 * The state of a list of Products and ProductVariants by id, such as a Market's exclusions or a
 * SalesChannel's assortment: the names of the items, and adding and removing one.
 */
export function useCatalogItemLists({
    productIds,
    variantIds,
    add,
    remove,
    onChanged,
}: CatalogItemListsOptions) {
    const productNames = useQuery({
        queryKey: ['catalogProductNames', productIds],
        queryFn: () =>
            api.query(catalogProductNamesDocument, { ids: [...productIds], take: productIds.length }),
        enabled: productIds.length > 0,
        placeholderData: undefined,
    });
    const variantNames = useQuery({
        queryKey: ['catalogVariantNames', variantIds],
        queryFn: () =>
            api.query(catalogVariantNamesDocument, { ids: [...variantIds], take: variantIds.length }),
        enabled: variantIds.length > 0,
        placeholderData: undefined,
    });

    const products: CatalogItem[] = productIds.map(id => ({
        id,
        name: productNames.data?.products.items.find(item => item.id === id)?.name,
    }));
    const variants: CatalogItem[] = variantIds.map(id => {
        const variant = variantNames.data?.productVariants.items.find(item => item.id === id);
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
