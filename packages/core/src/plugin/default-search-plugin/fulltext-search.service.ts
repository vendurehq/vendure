import { Inject, Injectable } from '@nestjs/common';
import { SearchInput, SearchResponse } from '@vendure/common/lib/generated-types';

import { RequestContext } from '../../api/common/request-context';
import { ForbiddenError, InternalServerError } from '../../common/error/errors';
import { getDatabaseType } from '../../connection/database-type';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Collection, FacetValue } from '../../entity';
import { EventBus } from '../../event-bus/event-bus';
import { SearchEvent } from '../../event-bus/events/search-event';
import { Job } from '../../job-queue/job';
import { BuyerIdentityService } from '../../service/services/buyer-identity.service';
import { BuyerVisibilityService } from '../../service/services/buyer-visibility.service';
import { CollectionService } from '../../service/services/collection.service';
import { FacetValueService } from '../../service/services/facet-value.service';
import { SearchService } from '../../service/services/search.service';

import { PLUGIN_INIT_OPTIONS } from './constants';
import { SearchIndexService } from './indexer/search-index.service';
import { MysqlSearchStrategy } from './search-strategy/mysql-search-strategy';
import { PostgresSearchStrategy } from './search-strategy/postgres-search-strategy';
import {
    SearchStrategy,
    SearchStrategyInclude,
    SearchStrategyPrices,
    SearchVisibility,
} from './search-strategy/search-strategy';
import { SqliteSearchStrategy } from './search-strategy/sqlite-search-strategy';
import { DefaultSearchPluginInitOptions } from './types';

/**
 * The result of a search, with its FacetValues and Collections.
 */
export interface FulltextSearchResult {
    items: SearchResponse['items'];
    totalItems: number;
    facetValues: Array<{ facetValue: FacetValue; count: number }>;
    collections: Array<{ collection: Collection; count: number }>;
    prices: SearchStrategyPrices;
}

/**
 * Search indexing and full-text search for supported databases. See the various
 * SearchStrategy implementations for db-specific code.
 */
@Injectable()
export class FulltextSearchService {
    private _searchStrategy: SearchStrategy;

    constructor(
        private connection: TransactionalConnection,
        private eventBus: EventBus,
        private facetValueService: FacetValueService,
        private collectionService: CollectionService,
        private searchIndexService: SearchIndexService,
        private searchService: SearchService,
        private buyerIdentityService: BuyerIdentityService,
        private buyerVisibilityService: BuyerVisibilityService,
        @Inject(PLUGIN_INIT_OPTIONS) private options: DefaultSearchPluginInitOptions,
    ) {
        this.searchService.adopt(this);
        this.setSearchStrategy();
    }

    /**
     * Perform a fulltext search according to the provided input arguments. The page, the total and
     * the FacetValue and Collection counts come from one call to the SearchStrategy, which computes
     * only the parts in `include`. A Shop API search covers only the variants that the active buyer
     * may see; an Admin API search is unrestricted.
     */
    async search(
        ctx: RequestContext,
        input: SearchInput,
        enabledOnly: boolean = false,
        include: SearchStrategyInclude = {
            items: true,
            totalItems: true,
            facetValues: true,
            collections: true,
            prices: true,
        },
    ): Promise<FulltextSearchResult> {
        const visibility = await this.getVisibility(ctx);
        const result = await this._searchStrategy.search(ctx, input, { enabledOnly, include, visibility });
        await this.eventBus.publish(new SearchEvent(ctx, input));
        const [facetValues, collections] = await Promise.all([
            include.facetValues
                ? this.facetValueService.findByIds(ctx, Array.from(result.facetValues.keys()))
                : [],
            include.collections
                ? this.collectionService.findByIds(ctx, Array.from(result.collections.keys()))
                : [],
        ]);
        return {
            items: result.items,
            totalItems: result.totalItems,
            facetValues: facetValues.map(facetValue => ({
                facetValue,
                count: result.facetValues.get(facetValue.id.toString()) as number,
            })),
            collections: collections.map(collection => ({
                collection,
                count: result.collections.get(collection.id.toString()) as number,
            })),
            prices: result.prices,
        };
    }

    /**
     * Return a list of all FacetValues which appear in the result set.
     */
    async facetValues(
        ctx: RequestContext,
        input: SearchInput,
        enabledOnly: boolean = false,
    ): Promise<Array<{ facetValue: FacetValue; count: number }>> {
        return (await this.search(ctx, input, enabledOnly, { facetValues: true })).facetValues;
    }

    /**
     * Return a list of all Collections which appear in the result set.
     */
    async collections(
        ctx: RequestContext,
        input: SearchInput,
        enabledOnly: boolean = false,
    ): Promise<Array<{ collection: Collection; count: number }>> {
        return (await this.search(ctx, input, enabledOnly, { collections: true })).collections;
    }

    /**
     * Rebuilds the full search index.
     */
    async reindex(ctx: RequestContext): Promise<Job> {
        // A reindex rebuilds a Store's index, which is not a Seller's to rebuild
        if (ctx.isSellerContext) {
            throw new ForbiddenError();
        }
        const job = await this.searchIndexService.reindex(ctx);
        return job as any;
    }

    /**
     * The visibility of the active buyer in the Shop API. Buyer visibility never applies to the
     * Admin API.
     */
    private getVisibility(ctx: RequestContext): Promise<SearchVisibility | undefined> {
        if (ctx.apiType !== 'shop') {
            return Promise.resolve(undefined);
        }
        return this.buyerVisibilityService.getVisibility(ctx, {
            buyer: this.buyerIdentityService.forActiveUser(ctx),
        });
    }

    /**
     * Sets the SearchStrategy appropriate to th configured database type.
     */
    private setSearchStrategy() {
        if (this.options.searchStrategy) {
            this._searchStrategy = this.options.searchStrategy;
        } else {
            switch (getDatabaseType(this.connection.rawConnection)) {
                case 'mysql':
                case 'mariadb':
                case 'aurora-mysql':
                    this._searchStrategy = new MysqlSearchStrategy();
                    break;
                case 'sqlite':
                case 'sqljs':
                case 'better-sqlite3':
                    this._searchStrategy = new SqliteSearchStrategy();
                    break;
                case 'postgres':
                case 'aurora-postgres':
                case 'cockroachdb':
                    this._searchStrategy = new PostgresSearchStrategy();
                    break;
                default:
                    throw new InternalServerError('error.database-not-supported-by-default-search-plugin');
            }
        }
    }

    public get searchStrategy(): SearchStrategy {
        return this._searchStrategy;
    }
}
