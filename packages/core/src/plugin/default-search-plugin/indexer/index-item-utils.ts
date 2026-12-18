/**
 * The `productVariantId` of the rows of a Product without variants. The rows are keyed by the
 * Product as well, so the rows of two such Products do not collide.
 *
 * It is a string, so that it is compared as a string with the varchar id columns of UUID ids. As a
 * number, MySQL would compare a UUID as a number, and a UUID which starts with a letter equals 0.
 */
export const SYNTHETIC_VARIANT_ID = '0';

/**
 * Deduplicates the given rows by the given key properties, keeping the last occurrence of each key.
 *
 * Deduplication is a prerequisite for persisting a batch with `upsert()`: postgres rejects
 * an INSERT ... ON CONFLICT DO UPDATE statement which affects the same row more than once.
 */
export function dedupeByKey<T extends object>(rows: T[], keyProperties: Array<keyof T & string>): T[] {
    const rowsByKey = new Map<string, T>();
    for (const row of rows) {
        rowsByKey.set(keyProperties.map(property => String(row[property])).join(':'), row);
    }
    return Array.from(rowsByKey.values());
}
