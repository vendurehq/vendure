/**
 * Reads a paginated list page by page until every item is read, or `maxItems` are.
 */
export async function fetchAllPages<T>(
    fetchPage: (skip: number, take: number) => Promise<{ items: T[]; totalItems: number }>,
    pageSize: number,
    maxItems: number,
): Promise<{ items: T[]; complete: boolean }> {
    const items: T[] = [];
    let totalItems = Infinity;
    while (items.length < totalItems && items.length < maxItems) {
        const page = await fetchPage(items.length, Math.min(pageSize, maxItems - items.length));
        totalItems = page.totalItems;
        items.push(...page.items);
        if (!page.items.length) {
            break;
        }
    }
    return { items, complete: items.length >= totalItems };
}
