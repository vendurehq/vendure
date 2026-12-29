/**
 * The most rows a card of the variant page shows, for its Stores, price lists or stock locations.
 * With more, the rows with something unusual come first and the others wait behind a search or
 * "Show all".
 */
export const MAX_PLAIN_ROWS = 6;

/**
 * Whether the shop has several Stores, so that the page names them. While the Stores load the answer
 * is no, so that a shop with one Store never sees Store names, blocks and steps for a moment. The
 * price card waits for the Stores before it shows its prices. When their request fails, the answer
 * stays no: there is no Store to name.
 */
export function hasSeveralStores(stores: { totalItems: number } | undefined): boolean {
    return (stores?.totalItems ?? 0) > 1;
}
