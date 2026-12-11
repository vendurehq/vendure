import { SearchSqlDialect, SqlSearchStrategy } from './sql-search-strategy';

/**
 * @description A rather naive search for SQLite / SQL.js. Rather than proper
 * full-text searching, it uses a weighted `LIKE '%term%'` operator instead.
 *
 * It searches in one statement, as every {@link SqlSearchStrategy} does, on both SQLite drivers,
 * `better-sqlite3` and `sqljs`. The search reads the index rows of every Store in the request
 * language, and joins the prices of the request's Market to them. So with many Stores which share
 * no products, a search reads the rows of them all: use Postgres for that case.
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
        materializedCte: true,
        boolOr: expression => `MAX(${expression})`,
        jsonPairs: (id, count) => `json_group_array(json_array(${id}, ${count}))`,
        nameOrder: expression => `${expression} COLLATE NOCASE`,
    };
}
