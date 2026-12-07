import { SearchSqlDialect, SqlSearchStrategy } from './sql-search-strategy';

/**
 * @description A rather naive search for SQLite / SQL.js. Rather than proper
 * full-text searching, it uses a weighted `LIKE '%term%'` operator instead.
 *
 * @docsCategory DefaultSearchPlugin
 */
export class SqliteSearchStrategy extends SqlSearchStrategy {
    protected readonly dialect: SearchSqlDialect = {
        term: (term, col, param) => {
            // Note: SQLite does not natively have fulltext search capabilities,
            // so we just use a weighted LIKE match
            const likeTerm = param(`%${term}%`);
            const like = (name: string) => `${col(name)} LIKE ${likeTerm}`;
            return {
                condition: `(${like('sku')} OR ${like('productName')} OR ${like('productVariantName')} OR ${like('description')})`,
                score:
                    `(CASE WHEN ${like('sku')} THEN 10 ELSE 0 END + CASE WHEN ${like('productName')} THEN 3 ELSE 0 END + ` +
                    `CASE WHEN ${like('productVariantName')} THEN 2 ELSE 0 END + CASE WHEN ${like('description')} THEN 1 ELSE 0 END)`,
            };
        },
        idArray: expression => `json_group_array(DISTINCT ${expression})`,
        boolOr: expression => `MAX(${expression})`,
        jsonPairs: (id, count) => `json_group_array(json_array(${id}, ${count}))`,
        nameOrder: expression => `${expression} COLLATE NOCASE`,
    };
}
