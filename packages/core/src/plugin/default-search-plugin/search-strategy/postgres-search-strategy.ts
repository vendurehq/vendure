import { ID } from '@vendure/common/lib/shared-types';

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
 * creates a GIN index on the owner Store of the row and `tsv`, with the `btree_gin` extension, so
 * that a Store which owns its catalogue searches only its own rows. Global rows have the owner key
 * of 0 (or an empty string with UUID ids) in that index. If the extension can't be created, the
 * index covers `tsv` alone.
 *
 * @docsCategory DefaultSearchPlugin
 */
export class PostgresSearchStrategy extends SqlSearchStrategy {
    private ownerSentinel: string | number = 0;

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
        ownerCondition: (col, param, storeId: ID) =>
            `COALESCE(${col('ownerStoreId')}, ${param(this.ownerSentinel)}) IN (${param(this.ownerSentinel)}, ${param(storeId)})`,
    };

    async init(injector: Injector) {
        await super.init(injector);
        const metadata = this.connection.rawConnection.getMetadata(SearchItem);
        const ownerColumn = metadata.findColumnWithPropertyName('ownerStoreId');
        this.ownerSentinel = ownerColumn?.type === 'varchar' || ownerColumn?.type === String ? '' : 0;
        await this.createTextIndex(metadata.tableName);
    }

    /**
     * Creates the GIN index on (owner Store, `tsv`), or on `tsv` alone without `btree_gin`.
     */
    private async createTextIndex(tableName: string) {
        const e = (name: string) => this.connection.rawConnection.driver.escape(name);
        const sentinel = this.ownerSentinel === '' ? `''` : '0';
        const query = (sql: string) => this.connection.rawConnection.query(sql);
        try {
            await query('CREATE EXTENSION IF NOT EXISTS btree_gin');
            await query(
                `CREATE INDEX IF NOT EXISTS ${e('IDX_search_item_owner_tsv')} ON ${e(tableName)} ` +
                    `USING GIN ((COALESCE(${e('ownerStoreId')}, ${sentinel})), ${e('tsv')})`,
            );
        } catch (err: unknown) {
            Logger.warn(
                'Could not create the btree_gin extension, so the search index is not keyed by Store. ' +
                    'A search in a Store which shares no Products with the other Stores reads the matches of all ' +
                    `Stores. ${err instanceof Error ? err.message : String(err)}`,
                loggerCtx,
            );
            try {
                await query(
                    `CREATE INDEX IF NOT EXISTS ${e('IDX_search_item_tsv')} ON ${e(tableName)} USING GIN (${e('tsv')})`,
                );
            } catch (innerErr: unknown) {
                Logger.error(
                    `Could not create the search text index: ${innerErr instanceof Error ? innerErr.message : String(innerErr)}`,
                    loggerCtx,
                );
            }
        }
    }
}
