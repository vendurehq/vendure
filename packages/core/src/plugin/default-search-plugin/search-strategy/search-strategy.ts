import { PriceRange, SearchResult } from '@vendure/common/lib/generated-types';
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
    prices?: boolean;
}

/**
 * @description
 * The lowest and highest price of the results of a search, left out of which are the results
 * without a price. A range is undefined when no result has a price.
 *
 * @docsCategory DefaultSearchPlugin
 * @since 4.0.0
 */
export interface SearchStrategyPrices {
    range?: PriceRange;
    rangeWithTax?: PriceRange;
}

/**
 * @description
 * The buyer visibility of a search: which variants the buyer of the request may see. A search is
 * `unrestricted`, or limited by `sets`. Each set holds the visibility keys of the buyer under one
 * buyer visibility strategy, named by its `strategyCode`. A variant is visible when it passes
 * every set, so several strategies intersect. An SQL strategy finds each strategy by its code, to
 * join its membership table. An external engine requires each set over its key field.
 *
 * @docsCategory DefaultSearchPlugin
 * @since 4.0.0
 */
export type SearchVisibility =
    | { unrestricted: true }
    | { unrestricted: false; sets: Array<{ strategyCode: string; keys: string[] }> };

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
    /**
     * @description
     * The buyer visibility of the search. Undefined is unrestricted. The built-in strategies
     * accept it, and do not apply it yet.
     */
    visibility?: SearchVisibility;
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
    prices: SearchStrategyPrices;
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
 * A Shop search returns only the variants in the assortment of the request's SalesChannel. The
 * price filters and the price range of the response leave out variants without a price, and
 * without a Market they find nothing. `purchasable` is true when the variant is on sale in the
 * Market, has a price and has stock; a grouped result is purchasable when one of its variants is.
 *
 * Buyer visibility, when `visibility` restricts the search, is a filter like the others, so the
 * page, the total and the counts cover only what the buyer can see.
 *
 * The `@vendure/testing` package has a contract suite for search plugins: see
 * {@link searchContractCases}. A plugin runs it against its own engine. Each plugin also names its
 * engine check, the test that proves its grouped counts are exact and that a price range filter is
 * still correct after grouped searches with facets, since an engine may count groups
 * approximately or cache such a filter.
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
