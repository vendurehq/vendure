import { PriceRange, SearchResult } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api';
import { InjectableStrategy } from '../../../common';
import { BuyerVisibility, BuyerVisibilitySet } from '../../../service/services/buyer-visibility.service';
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
 * What the buyer of a search may see, from the {@link BuyerVisibilityService}. A search is either
 * unrestricted, or restricted to the variants which every set allows: a variant passes a set when it
 * has one of the set's keys. So the sets intersect, and a set without keys allows nothing.
 *
 * Each set comes from one {@link BuyerVisibilityStrategy}, named by its code. The SQL strategies
 * join the strategy's membership table. An external engine indexes each variant's keys as a filter
 * field, and ANDs the sets over that field. When documents are shared across Stores, the keys must
 * be unique across Stores, or prefixed by the Store.
 *
 * @docsCategory DefaultSearchPlugin
 * @since 4.0.0
 */
export type SearchVisibility =
    | Extract<BuyerVisibility, { unrestricted: true }>
    | { unrestricted: false; sets: SearchVisibilitySet[] };

/**
 * @description
 * The visibility keys of one {@link BuyerVisibilityStrategy}, as part of a {@link SearchVisibility}.
 *
 * @docsCategory DefaultSearchPlugin
 * @since 4.0.0
 */
export type SearchVisibilitySet = Omit<BuyerVisibilitySet, 'versions'>;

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
     * The buyer's visibility. The Shop API passes it for the active buyer; the Admin API passes
     * none, and so searches unrestricted. It filters the variants before grouping and counting, so
     * the total, the FacetValue and Collection counts and the price range cover only what the
     * buyer may see.
     *
     * @since 4.0.0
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
 * With a restricted `visibility`, only the variants the buyer may see are found, so a grouped result
 * and its counts cover only those variants.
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
