import { SearchResult } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api';
import { InjectableStrategy } from '../../../common';
import { SearchInput } from '../types';

/**
 * @description
 * The parts of a search result which a {@link SearchStrategy} computes. A part which is not
 * requested may be left empty, so a query which only needs the total does not build the page.
 *
 * @docsCategory DefaultSearchPlugin
 * @since 4.0.0
 */
export interface SearchStrategyInclude {
    items?: boolean;
    totalItems?: boolean;
    facetValues?: boolean;
    collections?: boolean;
}

/**
 * @description
 * The options of a call to `SearchStrategy.search()`.
 *
 * @docsCategory DefaultSearchPlugin
 * @since 4.0.0
 */
export interface SearchStrategyOptions {
    /**
     * @description
     * Only on-sale results, as the Shop API returns them.
     */
    enabledOnly: boolean;
    include: SearchStrategyInclude;
}

/**
 * @description
 * The result of a call to `SearchStrategy.search()`. `facetValues` and `collections` map an id to
 * the number of results which have it: products when the input groups by product, else variants.
 *
 * @docsCategory DefaultSearchPlugin
 * @since 4.0.0
 */
export interface SearchStrategyResult {
    items: SearchResult[];
    totalItems: number;
    facetValues: Map<ID, number>;
    collections: Map<ID, number>;
}

/**
 * @description
 * This interface defines the contract that any database-specific search implementations
 * should follow.
 *
 * A search returns the page, the total and the FacetValue and Collection counts of one input in one
 * call, so that an implementation can compute them in one statement. Filters run before grouping
 * and counting: the total and every count cover only the results the page is taken from, and are
 * product counts when the input groups by product.
 *
 * In a context with a Market, the results are the variants which the Market's Store has, with their
 * price in the Market. A variant without a price there is returned last, with a `null` price. In a
 * Seller context, the results are the Seller's own Products, in a Store context without a Market,
 * the variants which the Store has, and in a global context without a Market, every Product. These
 * have no price. The index knows which variants a Store has from their price rows, one per Market,
 * so a Store without a Market finds nothing, not even its Products without variants.
 *
 * :::info
 *
 * This is configured via the `searchStrategy` property of
 * the {@link DefaultSearchPluginInitOptions}.
 *
 * :::
 *
 * @docsCategory DefaultSearchPlugin
 */
export interface SearchStrategy extends InjectableStrategy {
    /**
     * @since 4.0.0
     */
    search(
        ctx: RequestContext,
        input: SearchInput,
        options: SearchStrategyOptions,
    ): Promise<SearchStrategyResult>;
}
