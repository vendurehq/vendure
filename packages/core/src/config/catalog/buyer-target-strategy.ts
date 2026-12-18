import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';

import { Buyer } from './product-variant-buyer-price-strategy';

export { PUBLIC_BUYER_TARGET_TYPE } from '../../common/constants';

/**
 * @description
 * Identifies a buyer target, such as `{ type: 'customerGroup', targetId: '3' }`. A feature scoped
 * to specific buyers, such as a PriceList, stores these keys and applies to any buyer matching one.
 * Its string form is `type:targetId`.
 *
 * @docsCategory products & stock
 * @docsPage BuyerTargetStrategy
 * @since 4.0.0
 */
export interface BuyerTargetKey {
    type: string;
    /**
     * @description
     * The ID as a string, or `''` for the public.
     */
    targetId: string;
}

/**
 * @description
 * The owner of the thing which targets buyers.
 *
 * @docsCategory products & stock
 * @docsPage BuyerTargetStrategy
 * @since 4.0.0
 */
export interface BuyerTargetScope {
    /**
     * @description
     * The owning Store, or `null` if the owner is not a Store.
     */
    storeId: ID | null;
    /**
     * @description
     * The owning Seller, or `null` if the owner is not a Seller. Both are `null` for a global owner.
     */
    sellerId: ID | null;
}

/**
 * @description
 * Defines one type of buyer target, such as a Customer group. The {@link BuyerTargetService} asks
 * each strategy which targets of its type a buyer matches, and PriceLists (or other buyer-scoped
 * features) use those targets to match buyers. For example, a B2B plugin can add a `company` target
 * type so administrators can attach negotiated PriceLists to corporate accounts, or an ERP
 * integration can add a `loyaltyTier` target type backed by external tier codes.
 *
 * A plugin adds a type of its own to `catalogOptions.buyerTargetStrategies`:
 *
 * @example
 * ```ts
 * class LoyaltyTierBuyerTargetStrategy implements BuyerTargetStrategy {
 *   readonly type = 'loyaltyTier';
 *   private loyaltyService: LoyaltyService;
 *
 *   init(injector: Injector) {
 *     this.loyaltyService = injector.get(LoyaltyService);
 *   }
 *
 *   async getTargetIds(ctx: RequestContext, buyer: Buyer) {
 *     const customerId = await buyer.getCustomerId();
 *     return customerId ? this.loyaltyService.getTierIds(ctx, customerId) : [];
 *   }
 *
 *   hasTarget(ctx: RequestContext, targetId: ID) {
 *     return this.loyaltyService.tierExists(ctx, targetId);
 *   }
 * }
 *
 * \@VendurePlugin({
 *   configuration: config => {
 *     config.catalogOptions.buyerTargetStrategies?.push(new LoyaltyTierBuyerTargetStrategy());
 *     return config;
 *   },
 * })
 * export class LoyaltyPlugin {}
 * ```
 *
 * :::info
 *
 * This is configured via the `catalogOptions.buyerTargetStrategies` property of
 * your VendureConfig.
 *
 * :::
 *
 * @docsCategory products & stock
 * @docsPage BuyerTargetStrategy
 * @docsWeight 0
 * @since 4.0.0
 */
export interface BuyerTargetStrategy extends InjectableStrategy {
    /**
     * @description
     * The unique name of the target type: letters, digits, `-` and `_`, at most 64 characters.
     * It is stored with each target, so it must not change.
     */
    readonly type: string;
    /**
     * @description
     * Set when the IDs of this type are IDs of Vendure entities. The Admin API then decodes and
     * encodes them with the {@link EntityIdStrategy}, as it does other IDs. Otherwise they pass
     * through as they are, such as a tier code from an ERP.
     *
     * @default false
     */
    readonly entityIds?: boolean;
    /**
     * @description
     * The IDs of this type which the buyer matches. The result is cached for each request,
     * Customer and Company, so it must depend only on those and on the RequestContext.
     */
    getTargetIds(ctx: RequestContext, buyer: Buyer): ID[] | Promise<ID[]>;
    /**
     * @description
     * Returns whether the target exists and belongs to (or is accessible from) the owning Store or
     * Seller. Vendure calls this method when saving a PriceList or other entity that references the
     * target.
     */
    hasTarget(ctx: RequestContext, targetId: ID, scope: BuyerTargetScope): boolean | Promise<boolean>;
}
