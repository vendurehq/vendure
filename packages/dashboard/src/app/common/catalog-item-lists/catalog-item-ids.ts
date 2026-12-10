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

/**
 * The most ids one names query asks for. The Admin API refuses a list of more than 1000 items.
 */
export const CATALOG_NAMES_CHUNK_SIZE = 500;

/**
 * Splits `ids` into chunks of at most `chunkSize`, fetches the chunks in parallel and joins the
 * results, so that a list of any length can be looked up within the server's list limit.
 */
export async function fetchInChunks<T>(
    ids: readonly string[],
    chunkSize: number,
    fetchChunk: (chunk: string[]) => Promise<T[]>,
): Promise<T[]> {
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += chunkSize) {
        chunks.push(ids.slice(i, i + chunkSize));
    }
    const results = await Promise.all(chunks.map(fetchChunk));
    return results.flat();
}
