/**
 * @description
 * Escapes a TypeORM `tablePath` for raw SQL. With a schema or database, the path is
 * qualified, such as `public.price_list`, and each part is escaped on its own: escaping the whole
 * path would make one identifier of it.
 *
 * @internal
 */
export function escapeTablePath(driver: { escape(name: string): string }, tablePath: string): string {
    return tablePath
        .split('.')
        .map(part => driver.escape(part))
        .join('.');
}
