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
 * keys: one row for each key and variant. The visibility checks and the SQL conditions of the
 * {@link BuyerVisibilityService} are built from it, so the strategy's output stays a list of keys,
 * which an external search engine can index too.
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
 * Decides which ProductVariants of a Store a buyer may see. For example, a B2B distributor can
 * restrict each corporate buyer to its contracted or private-label SKUs—hiding other companies'
 * variants from search results and direct lookups—or restrict regulated trade-only SKUs to
 * verified accounts.
 *
 * Vendure evaluates this strategy after shared catalog checks (Listing, Market, and SalesChannel)
 * and before price availability checks. A hidden variant is not purchasable: its reason is
 * `NOT_VISIBLE_TO_BUYER` in the Admin API and `UNAVAILABLE` in the Shop API. A Product is visible
 * when at least one of its variants is visible.
 *
 * Configure strategies in `catalogOptions.buyerVisibilityStrategies`. When no strategies are
 * configured, every buyer sees every variant. When multiple strategies are configured, a variant is
 * visible only if every strategy permits it.
 *
 * The strategy receives an explicit buyer rather than the session, because draft orders, quotes and
 * jobs act for a buyer who is not the active user. Vendure caches the result for up to
 * `authOptions.sessionCacheTTL`, keyed by Store, Seller, Customer, and Company (using a shared
 * guest key in the Shop API when there is no Customer). The result must depend only on those
 * values—never on the Market, SalesChannel, or language of the request. A plugin whose data changes
 * calls `BuyerVisibilityService.invalidate()`.
 *
 * Buyer visibility does not hide the lines of a placed Order, order history or Admin lists: a placed
 * Order keeps showing its variants. `OrderService.checkOrderLines()` checks the lines of an active
 * Order. If a variant becomes hidden from the buyer, its OrderLine stays in the Order with the
 * reason `NOT_VISIBLE_TO_BUYER` and blocks the transition to `ArrangingPayment`.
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
     * Returns what the buyer may see in the Store of the context. `sellerId` is the Seller whose
     * offer is checked, or `undefined` for all offers of the variant. Reserved for Seller-scoped
     * visibility; Vendure core always passes `undefined`.
     */
    getVisibility(
        ctx: RequestContext,
        input: { buyer: Buyer; sellerId?: ID },
    ): BuyerVisibilityResult | Promise<BuyerVisibilityResult>;
    /**
     * @description
     * The table that lists the ProductVariants behind each key. Vendure checks at startup that the
     * entity is registered and has both properties.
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
