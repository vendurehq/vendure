import { SearchSqlDialect, SqlSearchStrategy } from './sql-search-strategy';

/**
 * @description A weighted fulltext search for MySQL / MariaDB.
 *
 * InnoDB FULLTEXT indexes can't be scoped by Store: a match is found among the rows of all Stores
 * before the Store's rows are selected. With many Stores which share no Products, use Postgres or
 * an external search engine.
 *
 * @docsCategory DefaultSearchPlugin
 */
export class MysqlSearchStrategy extends SqlSearchStrategy {
    protected readonly dialect: SearchSqlDialect = {
        term: (term, col, param) => {
            const safeTerm = term
                .replace(/"/g, '')
                .replace(/@/g, ' ')
                .trim()
                .replace(/[+\-*~<>]/g, ' ')
                .trim();
            const likeTerm = param(`%${safeTerm}%`);
            const match = (name: string) =>
                `MATCH (${col(name)}) AGAINST (${param(`${safeTerm}*`)} IN BOOLEAN MODE)`;
            return {
                condition: `(${col('sku')} LIKE ${likeTerm} OR ${match('productName')} OR ${match('productVariantName')} OR ${match('description')})`,
                score:
                    `(IF(${col('sku')} LIKE ${likeTerm}, 10, 0) + ${match('productName')} * 2 + ` +
                    `${match('productVariantName')} * 1.5 + ${match('description')} * 1)`,
            };
        },
        // JSON_ARRAYAGG has no DISTINCT in MySQL, and has no length limit, unlike GROUP_CONCAT
        idArray: expression => `JSON_ARRAYAGG(${expression})`,
        boolOr: expression => `MAX(${expression})`,
        jsonPairs: (id, count) => `JSON_ARRAYAGG(JSON_ARRAY(${id}, ${count}))`,
        nameOrder: expression => expression,
    };
}
