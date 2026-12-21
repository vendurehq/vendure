import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { PriceCalculationResult } from '../../common/types/common-types';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { Customer } from '../../entity/customer/customer.entity';
import { Order } from '../../entity/order/order.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';

/**
 * @description
 * The ProductVariantBuyerPriceStrategy calculates the unit price of a ProductVariant for a buyer and
 * a quantity. By default the {@link DefaultProductVariantBuyerPriceStrategy} is used, which resolves the
 * price from the {@link PriceList}s that apply to the buyer and the quantity.
 *
 * For example, a B2B supplier can look up real-time customer contract prices or packaging-unit
 * prices (single unit, case, or pallet) from an external ERP, or return `undefined` for unapproved
 * buyers to display "Log in to see price" or "Price on request" consistently on product pages and
 * in the cart.
 *
 * :::info
 *
 * This is configured via the `catalogOptions.productVariantBuyerPriceStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * ### Where the strategy is used
 *
 * * The {@link DefaultOrderItemPriceCalculationStrategy} calls it for the unit price of each OrderLine,
 *   for the Customer of the Order, through `ProductVariantService.calculateBuyerPriceForOrder()`.
 * * The Shop API `buyerPrice` and `buyerPrices` queries call it for the active Customer, without an Order.
 *   This lets a storefront display the buyer's base unit price.
 *
 * ### ProductVariantBuyerPriceStrategy vs ProductVariantPriceCalculationStrategy
 *
 * The {@link ProductVariantPriceCalculationStrategy} calculates the catalog price. It runs for each
 * ProductVariant that Vendure loads and for the search index, and it gives the `price` and
 * `priceWithTax` fields. It has no quantity and no Customer.
 *
 * The ProductVariantBuyerPriceStrategy runs after it, and receives the variant with the catalog price
 * in `listPrice`: the price of the public lists at a quantity of 1. Use it for a price that depends on
 * the buyer, the quantity or pricing data. The default strategy already covers price lists for a
 * Customer, a Customer group or a SalesChannel, and quantity tiers. A custom strategy can add, for
 * example, a base price from an external system, and call the default for the rest.
 *
 * `listPrice` is `null` when the variant has a price in the Store, but not in the currency of the
 * context. Vendure does not call `ProductVariantPriceCalculationStrategy` for that variant. A
 * strategy that returns a price for such a variant makes it purchasable, for example by converting
 * the price from another currency. Otherwise its reason is `PRICE_MISSING`. A variant with no price
 * at all in the Store is not available there, and the strategy does not run for it.
 *
 * ### The buyer
 *
 * The `buyer` argument tells the strategy who the price is for. In the cart it gives the Customer of
 * the Order, and for the `buyerPrice` and `buyerPrices` queries the Customer of the active User. A caller can pass its own
 * Buyer to `ProductVariantService.calculateBuyerPriceForOrder()` and `calculateBuyerPrice()`, for
 * example an order item layer that prices a shared cart for a company. `Buyer` loads nothing until
 * the strategy calls one of its methods. A strategy that caches its results must include the buyer
 * in the cache key.
 *
 * ### Pricing data
 *
 * The `data` argument carries pricing input that the strategy defines, for example a packaging unit.
 * In the cart, `data` is the OrderLine custom fields that the {@link OrderItemPriceCalculationStrategy}
 * chain passes down. For the `buyerPrice` and `buyerPrices` queries, it is the `customFields` of the query
 * input. This input exists when OrderLine custom fields are defined, and has the same input type as
 * `addItemToOrder`. To get the same price, a storefront passes the same values to both.
 *
 * The custom fields of a saved OrderLine can differ from the raw input: they can contain default
 * values, other custom fields, and relation entities in place of IDs. So read only the fields that the
 * strategy needs, and validate them.
 *
 * ### ProductVariantBuyerPriceStrategy vs OrderItemPriceCalculationStrategy
 *
 * The {@link OrderItemPriceCalculationStrategy} gives the price of an OrderLine and has the Order.
 * Keep logic in it that needs the Order, or that writes data to the OrderLine. Catalog pricing that
 * depends on the variant, the buyer, the quantity and the pricing data goes in the
 * ProductVariantBuyerPriceStrategy.
 *
 * A custom OrderItemPriceCalculationStrategy that replaces the default must call
 * `ProductVariantService.calculateBuyerPriceForOrder()`. This passes the Customer of the Order as the
 * buyer, or the `buyer` option, and the OrderLine custom fields as the data. Otherwise the cart does not
 * use this strategy. Prefer to add
 * your logic as a {@link StrategyLayer} over the default OrderItemPriceCalculationStrategy. A layer that
 * needs pricing data in a different shape changes the custom fields that it passes to `inner`.
 *
 * ### The buyer price and the cart price
 *
 * The `buyerPrice` query returns the buyer's base unit price. The final cart price can differ
 * because of logic in the OrderItemPriceCalculationStrategy, a guest Order (the session has no
 * Customer, but the Order has a guest Customer), the tax zone of the Order, or a custom
 * {@link TaxLineCalculationStrategy}.
 *
 * ### No price and metadata
 *
 * The strategy returns `undefined` when there is no price for this buyer, for example for "price on
 * request" or "log in to see prices". The `buyerPrice` query then gives `null`, and the variant's
 * `purchasable` field gives the reason `NO_BUYER_PRICE` (`PRICE_ON_REQUEST` in the Shop API). In the cart,
 * `ProductVariantService.calculateBuyerPriceForOrder()` throws an {@link UnpurchasableVariantError}. Then:
 *
 * * A new OrderLine is not added: the mutation returns a `VariantNotPurchasableError`.
 * * An OrderLine that is already in the Order keeps its current price, for example when the Customer
 *   of the Order changes, an address is set, the quantity changes, or an administrator modifies a
 *   placed Order.
 * * A currency change of the Order fails, because the current price is in the old currency.
 * * A login that merges the guest Order into the active Order of the Customer leaves out a guest line
 *   that has no price. The other guest lines are merged.
 *
 * A project that needs a stricter rule, for example to remove the line or to block the checkout, does
 * it in its own OrderItemPriceCalculationStrategy or {@link OrderProcess}.
 *
 * The result can carry `metadata`, for example the price rule that applied. An outer layer over the
 * OrderItemPriceCalculationStrategy can read it from the result of `inner`, and a plugin can read it
 * in a field resolver for the `BuyerPrice` GraphQL type. When the price is for an OrderLine, the line
 * records `metadata.appliedPriceList`, the {@link PriceList} that the price comes from, as its
 * `appliedPriceList`. A layer that replaces the price of an inner layer must not pass that key on.
 *
 * ### Performance
 *
 * Vendure does not cache the result. The `buyerPrice` and `buyerPrices` queries run the strategy once
 * for each input. If your strategy is slow, for example because it calls an
 * external system, it must cache the results itself.
 *
 * @docsCategory products & stock
 * @docsPage ProductVariantBuyerPriceStrategy
 * @since 4.0.0
 */
export interface ProductVariantBuyerPriceStrategy extends InjectableStrategy {
    /**
     * @description
     * Returns the price of a single unit, or `undefined` if there is no price for this buyer. The
     * `productVariant` has the catalog price and the tax rate applied: `listPrice`,
     * `listPriceIncludesTax`, `listPriceList`, `taxRateApplied` and `currencyCode` are set. `listPrice`
     * is `null` when the variant has no catalog price in the currency.
     */
    calculateUnitPrice(
        ctx: RequestContext,
        productVariant: ProductVariant,
        args: ProductVariantBuyerPriceArgs,
    ): PriceCalculationResult | undefined | Promise<PriceCalculationResult | undefined>;

    /**
     * @description
     * Whether a price preview can show the effect of a changed {@link PriceList} or Market price on
     * the prices of this strategy: the price comes only from the PriceLists and Market prices that
     * apply. When it isn't `true` for both this strategy and the {@link
     * ProductVariantPriceCalculationStrategy}, a preview of such a change returns no price.
     *
     * A layer over a strategy that sets it has it too, unless the layer sets its own value. A layer
     * whose price reads other data sets it to `false`.
     *
     * @since 4.0.0
     */
    readonly previewsPriceListChanges?: boolean;
}

/**
 * @description
 * The arguments passed to the `calculateUnitPrice` method of the configured
 * {@link ProductVariantBuyerPriceStrategy}.
 *
 * @docsCategory products & stock
 * @docsPage ProductVariantBuyerPriceStrategy
 * @since 4.0.0
 */
export interface ProductVariantBuyerPriceArgs {
    /**
     * @description
     * The number of units.
     */
    quantity: number;
    /**
     * @description
     * Pricing input that the strategy defines, for example the code of a packaging unit. Vendure does
     * not validate or interpret it: the strategy must do this.
     *
     * For the `buyerPrice` and `buyerPrices` queries, this is a copy of the `customFields` of the
     * query input, or `undefined`. In the cart, this is a copy of the OrderLine custom fields that the
     * {@link OrderItemPriceCalculationStrategy} receives.
     */
    data?: Record<string, unknown>;
    /**
     * @description
     * The buyer that the price is for.
     */
    buyer: Buyer;
    /**
     * @description
     * The Order, when the price is for one of its OrderLines. The {@link DefaultProductVariantBuyerPriceStrategy}
     * uses its tax zone, as the catalog price of the variant does.
     */
    order?: Order;
    /**
     * @description
     * The Seller whose offer the price is for, or `null`/omitted for the shop's own offer. For a
     * Seller's offer, the `productVariant` has the catalog price of that offer applied (`listPrice`
     * is the price of the Seller's lists), and the {@link DefaultProductVariantBuyerPriceStrategy}
     * resolves the price from the Seller's lists only.
     *
     * @since 4.0.0
     */
    sellerId?: ID | null;
}

/**
 * @description
 * The buyer that a {@link ProductVariantBuyerPriceStrategy} calculates the price for. It loads nothing
 * until a method is called, and each Customer is loaded once for each request. The
 * {@link BuyerIdentityService} creates it.
 *
 * @docsCategory products & stock
 * @docsPage ProductVariantBuyerPriceStrategy
 * @since 4.0.0
 */
export interface Buyer {
    /**
     * @description
     * Returns the ID of the Customer, or `undefined` for a buyer without a Customer. The
     * {@link BuyerIdentityService} also returns `undefined` for a Customer that is deleted or not
     * in the active Store, matching `getCustomer()`.
     */
    getCustomerId(): Promise<ID | undefined>;
    /**
     * @description
     * Returns the Customer, or `undefined` for a buyer without a Customer.
     */
    getCustomer(): Promise<Customer | undefined>;
    /**
     * @description
     * Returns the Company that the buyer buys for, or `undefined`. Vendure core has no Company
     * entity, so {@link BuyerIdentityService} always returns `undefined`.
     */
    getCompany(): Promise<BuyerCompany | undefined>;
}

/**
 * @description
 * The Company of a {@link Buyer}.
 *
 * @docsCategory products & stock
 * @docsPage ProductVariantBuyerPriceStrategy
 * @since 4.0.0
 */
export interface BuyerCompany {
    id: ID;
}
