import { ID, Type } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { VendureEntity } from '../../entity/base/base.entity';

import { Buyer } from './product-variant-buyer-price-strategy';

/**
 * @description
 * One visibility key of a {@link BuyerVisibilityStrategy}, for example the ID of a buyer catalog, with
 * a version that changes whenever the variants behind the key change. Response caches key on a hash
 * of the keys and versions, so a new version gives buyers with the key a new hash.
 *
 * @docsCategory products & stock
 * @docsPage BuyerVisibilityStrategy
 * @since 4.0.0
 */
export interface BuyerVisibilityKey {
    key: string;
    version: string;
}

/**
 * @description
 * What a {@link BuyerVisibilityStrategy} lets a buyer see: everything (`unrestricted: true`), or only
 * the ProductVariants that its membership table lists under one of the `keys`. An empty list of keys
 * hides every ProductVariant.
 *
 * @docsCategory products & stock
 * @docsPage BuyerVisibilityStrategy
 * @since 4.0.0
 */
export type BuyerVisibilityResult =
    | { unrestricted: true }
    | { unrestricted: false; keys: BuyerVisibilityKey[] };

/**
 * @description
 * The table in which a {@link BuyerVisibilityStrategy} lists the ProductVariants behind each of its
 * keys: one row for each key and variant. Vendure builds the SQL of every catalog read from it, so
 * the strategy's output stays a list of keys, which an external search engine can index too.
 *
 * @docsCategory products & stock
 * @docsPage BuyerVisibilityStrategy
 * @since 4.0.0
 */
export interface BuyerVisibilityMembership {
    /**
     * @description
     * The entity of the table, which the strategy's plugin registers.
     */
    entity: Type<VendureEntity>;
    /**
     * @description
     * The property of the entity that holds the visibility key.
     */
    keyColumn: string;
    /**
     * @description
     * The property of the entity that holds the ID of the ProductVariant.
     */
    variantIdColumn: string;
}

/**
 * @description
 * Decides which ProductVariants of a Store a buyer may see, for example by the buyer catalogs of
 * a B2B catalogs plugin. Vendure checks it after the gates that are the same for every buyer (the
 * Listing, the Market and the SalesChannel) and before the price reasons. A variant that it hides
 * is `NOT_VISIBLE_TO_BUYER` in the Admin API, and not there at all in the Shop API. A Product is
 * visible when at least one of its variants is.
 *
 * Configure strategies in `catalogOptions.buyerVisibilityStrategies`. With none, every buyer sees
 * every variant. With several, a variant is visible only when every strategy lets the buyer see it.
 *
 * The strategy receives an explicit buyer rather than the session, because draft orders, quotes and
 * jobs act for a buyer who is not the active user. Vendure caches its result for each buyer, Store
 * and session for up to `authOptions.sessionCacheTTL`. A plugin whose data changes calls
 * `BuyerVisibilityService.invalidate()`.
 *
 * Buyer visibility never applies to OrderLines, order history or Admin lists: a placed Order keeps
 * showing its variants.
 *
 * :::info
 *
 * This is configured via the `catalogOptions.buyerVisibilityStrategies` property of
 * your VendureConfig.
 *
 * :::
 *
 * @docsCategory products & stock
 * @docsPage BuyerVisibilityStrategy
 * @docsWeight 0
 * @since 4.0.0
 */
export interface BuyerVisibilityStrategy extends InjectableStrategy {
    /**
     * @description
     * A unique code for the strategy, at most 64 letters, digits, "-" or "_". It identifies the
     * strategy's keys, for example in the search index.
     */
    readonly code: string;
    /**
     * @description
     * Returns what the buyer may see in the Store of the context. The `sellerId` is the Seller whose
     * offer is checked, or `undefined` for every offer of the variant. Core does not pass it yet: it
     * is there so that a Seller-owned gate can be added later.
     */
    getVisibility(
        ctx: RequestContext,
        input: { buyer: Buyer; sellerId?: ID },
    ): BuyerVisibilityResult | Promise<BuyerVisibilityResult>;
    /**
     * @description
     * The table that lists the ProductVariants behind each key.
     */
    getMembership(): BuyerVisibilityMembership;
    /**
     * @description
     * Says why the strategy hides the variant from the buyer, for example which buyer catalogs were
     * checked. The Admin API shows it as `PurchasableStatus.detail` when a buyer is given. The
     * `keys` are the buyer's keys from `getVisibility()`.
     */
    explain?(
        ctx: RequestContext,
        input: { buyer: Buyer; variantId: ID; keys: string[] },
    ): string | undefined | Promise<string | undefined>;
}
