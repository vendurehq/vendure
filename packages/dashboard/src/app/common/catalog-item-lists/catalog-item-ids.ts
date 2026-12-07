/**
 * The kinds of catalog item which a list of Market exclusions or a SalesChannel assortment holds.
 */
export type CatalogItemKind = 'product' | 'variant';

export interface CatalogItemsInput {
    productIds?: string[];
    productVariantIds?: string[];
}

/**
 * The input of the add and remove mutations of Market exclusions and SalesChannel assortments,
 * which take Products and ProductVariants in separate lists.
 */
export function toCatalogItemsInput(kind: CatalogItemKind, ids: string[]): CatalogItemsInput {
    return kind === 'product' ? { productIds: ids } : { productVariantIds: ids };
}
