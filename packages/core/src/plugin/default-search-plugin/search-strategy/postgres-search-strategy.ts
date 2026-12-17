import { Injector } from '../../../common';
import { Logger } from '../../../config/logger/vendure-logger';
import { SearchItem } from '../entities/search-item.entity';

import { SearchSqlDialect, SqlSearchStrategy } from './sql-search-strategy';

const loggerCtx = 'PostgresSearchStrategy';

/**
 * The relevance weights of the `tsv` column's parts, in the order D, C, B, A: description, variant
 * name, Product name and SKU, in the ratio 1 : 1.5 : 2 : 10.
 */
const RANK_WEIGHTS = '{0.1,0.15,0.2,1.0}';

/**
 * @description A weighted fulltext search for PostgeSQL.
 *
 * The indexer writes the text of each row into a `tsvector` column, `tsv`. On init, the strategy
 * creates a GIN index on `tsv`.
 *
 * @docsCategory DefaultSearchPlugin
 */
export class PostgresSearchStrategy extends SqlSearchStrategy {
    protected readonly dialect: SearchSqlDialect = {
        term: (term, col, param) => {
            // join multiple words with the logical AND operator
            const query = term
                .replace(/['":\\!|&()]/g, ' ')
                .split(/\s+/g)
                .filter(t => t.length > 0)
                .map(t => `'${t}':*`)
                .join(' & ');
            const tsQuery = `to_tsquery(${param(query)})`;
            return {
                condition: `${col('tsv')} @@ ${tsQuery}`,
                score: `(ts_rank_cd(CAST(${param(RANK_WEIGHTS)} AS float4[]), ${col('tsv')}, ${tsQuery}) * 10)`,
            };
        },
        idArray: expression => `json_agg(DISTINCT CAST(${expression} AS varchar))`,
        materializedCte: true,
        boolOr: expression => `bool_or(${expression})`,
        jsonPairs: (id, count) => `json_agg(json_build_array(${id}, ${count}))`,
        nameOrder: expression => expression,
    };

    async init(injector: Injector) {
        await super.init(injector);
        await this.createTextIndex(this.connection.rawConnection.getMetadata(SearchItem).tableName);
    }

    /**
     * Creates the GIN index on `tsv`. TypeORM can't declare a GIN index, so it is created here.
     */
    private async createTextIndex(tableName: string) {
        const e = (name: string) => this.connection.rawConnection.driver.escape(name);
        try {
            await this.connection.rawConnection.query(
                `CREATE INDEX IF NOT EXISTS ${e('IDX_search_item_tsv')} ON ${e(tableName)} USING GIN (${e('tsv')})`,
            );
        } catch (err: unknown) {
            Logger.error(
                `Could not create the search text index: ${err instanceof Error ? err.message : String(err)}`,
                loggerCtx,
            );
        }
    }
}
