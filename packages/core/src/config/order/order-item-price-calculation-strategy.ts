import { AdjustmentType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { PriceCalculationResult } from '../../common/types/common-types';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { Buyer } from '../catalog/product-variant-buyer-price-strategy';

/**
 * @description
 * The OrderItemPriceCalculationStrategy defines the listPrice of an OrderLine when adding an item to an Order. By default the
 * {@link DefaultOrderItemPriceCalculationStrategy} is used.
 *
 * The default strategy returns the price of the {@link ProductVariantBuyerPriceStrategy} for the Customer of the Order.
 * For catalog pricing that depends on the ProductVariant, the buyer, the quantity and the OrderLine custom fields, use
 * the ProductVariantBuyerPriceStrategy instead. Then the Shop API `buyerPrice` and `buyerPrices` queries give the
 * same base unit price. Keep logic here that needs the Order, or that writes data to the OrderLine. A custom strategy that
 * replaces the default calls `ProductVariantService.calculateBuyerPriceForOrder()`, so that the cart still uses the
 * ProductVariantBuyerPriceStrategy.
 *
 * :::info
 *
 * This is configured via the `orderOptions.orderItemPriceCalculationStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * ### When is the strategy invoked ?
 * * addItemToOrder (only on the new order line)
 * * adjustOrderLine  (only on the adjusted order line)
 * * setOrderShippingAddress (on all order lines)
 * * setOrderBillingAddress (on all order lines)
 * * when the Customer of an active Order or a draft Order changes, for example with setCustomerForOrder,
 *   setCustomerForDraftOrder, or a login that gives the guest Order to a Customer (on all order lines)
 *
 * When the strategy throws an {@link UnpurchasableVariantError} for an order line that is already in the Order, the
 * line keeps its current price, except on a currency change of the Order. This also applies to `modifyOrder`. For a
 * new order line, the line is not added: `addItemToOrder`, `addItemsToOrder`, `addItemToDraftOrder` and `modifyOrder`
 * return a `VariantNotPurchasableError` with the reason of the error.
 *
 * ### OrderItemPriceCalculationStrategy vs Promotions
 * Both the OrderItemPriceCalculationStrategy and Promotions can be used to alter the price paid for a product.
 *
 * The main difference is when a Promotion is applied, it adds a `discount` line to the Order, and the regular
 * price is used for the value of `OrderLine.listPrice` property, whereas
 * the OrderItemPriceCalculationStrategy actually alters the value of `OrderLine.listPrice` itself, and does not
 * add any discounts to the Order.
 *
 * Use OrderItemPriceCalculationStrategy if:
 *
 * * The price calculation is based on the properties of the ProductVariant and any CustomFields
 *   specified on the OrderLine, for example via a product configurator.
 * * The logic is a permanent part of your business requirements.
 *
 * Use Promotions if:
 *
 * * You want to implement "discounts" and "special offers"
 * * The calculation is not a permanent part of your business requirements.
 * * The price depends on dynamic aspects such as quantities and which other
 *   ProductVariants are in the Order.
 * * The configuration of the logic needs to be manipulated via the Admin UI.
 *
 * ### Example use-cases
 *
 * A custom OrderItemPriceCalculationStrategy can be used to implement things like:
 *
 * * A gift-wrapping service, where a boolean custom field is defined on the OrderLine. If `true`,
 *   a gift-wrapping surcharge would be added to the price.
 * * A product-configurator where e.g. various finishes, colors, and materials can be selected and stored
 *   as OrderLine custom fields (see [the Custom Fields guide](/developer-guide/custom-fields/).
 * * Price lists or bulk pricing, where different price bands are stored e.g. in a customField on the ProductVariant, and this
 *   is used to calculate the price based on the current quantity. Since v4.0.0, prefer the
 *   {@link ProductVariantBuyerPriceStrategy} for this, so that the storefront can show the same price.
 *
 * @docsCategory Orders
 */
export interface OrderItemPriceCalculationStrategy extends InjectableStrategy {
    /**
     * @description
     * Receives the ProductVariant to be added to the Order as well as any OrderLine custom fields and returns
     * the price for a single unit as an integer at the configured {@link MoneyStrategy} precision.
     * For example, at precision 4, return `9595` for a unit price of 0.9595.
     *
     * Note: if you have any `relation` type custom fields defined on the OrderLine entity, they will only be
     * passed in to this method if they are set to `eager: true`. Otherwise, you can use the {@link EntityHydrator}
     * to join the missing relations.
     *
     * Note: the `quantity` argument was added in v2.0.0
     *
     * The method may write to `orderLineCustomFields`, for example to record which price list
     * applied. The values are stored on the OrderLine along with its price. Pricing runs on a
     * working copy of the Order, so a write to any other part of the Order or the OrderLine is not
     * stored.
     *
     * The optional `options.buyer` argument (since v4.0.0) is the {@link Buyer} that the price is for.
     * Vendure does not pass it. A layer can pass it to `inner`, so that the inner strategies price the
     * OrderLine for a different Buyer than the Customer of the Order, for example a company for a
     * shared cart. The {@link DefaultOrderItemPriceCalculationStrategy} passes it to
     * `ProductVariantService.calculateBuyerPriceForOrder()`. If it is not given, the price is for the
     * Customer of the Order.
     *
     * The optional `options.sellerId` argument (since v4.0.0) is the {@link Seller} of the
     * OrderLine's offer, and `null` for the shop's own offer. Vendure passes it, and the
     * `productVariant` then has the price of the Seller's offer, from the Seller's own lists. The
     * {@link DefaultOrderItemPriceCalculationStrategy} passes it on to the buyer price strategy.
     *
     * When Vendure reprices multiple lines of an Order, it may call `calculateUnitPrice`
     * concurrently for those lines against the pre-mutation `order.lines` so that DataLoader-backed
     * lookups batch into a single query, and then apply the returned prices sequentially. Pricing
     * that depends on the updated prices of other lines in the Order should use
     * {@link OrderItemPriceCalculationStrategy.calculateLinePrices}.
     */
    calculateUnitPrice(
        ctx: RequestContext,
        productVariant: ProductVariant,
        orderLineCustomFields: { [key: string]: any },
        order: Order,
        quantity: number,
        options?: { buyer?: Buyer; sellerId?: ID | null },
    ): PriceCalculationResult | Promise<PriceCalculationResult>;

    /**
     * @description
     * Optionally returns the price of whole lines, for their quantities, as integers in the
     * smallest unit of the configured {@link MoneyStrategy} precision. Use this when an external
     * system such as an ERP prices a line as a total that no whole unit price reproduces.
     *
     * For example, at precision 2 an ERP may price 20 units at 1.235 each as 24.70. Return
     * `{ price: 2470, priceIncludesTax: true }` for that line. The line total is then exactly 24.70,
     * and the unit price shown for the line is the rounded 1.24.
     *
     * Vendure calls this once each time it prices an Order that is not placed, such as an active or
     * a draft Order, with every line of the Order, so
     * that an ERP can price them in a single request and a change to one line, or to the Order,
     * can change the price of another. Identical pricing runs within a request are priced once. On
     * a placed Order it is called with every line whenever a line is added or changed. Return an
     * array with one entry per line, in the same order. An entry of `undefined` prices that line
     * with `calculateUnitPrice` instead.
     *
     * Vendure applies tax and promotions to the line total. A partial cancellation keeps the paid
     * value of the remaining units without calling this method. The line total is stored on the
     * OrderLine, so placed Orders keep their prices if this method is later removed.
     *
     * A result can also carry the line's own discounts and charges, as an ERP returns them, so
     * that they are stored as separate parts rather than folded into the price. See
     * {@link LinePriceResult}.
     *
     * @example
     * ```ts
     * import {
     *     LinePriceCalculationInput,
     *     Order,
     *     OrderItemPriceCalculationStrategy,
     *     PriceCalculationResult,
     *     ProductVariant,
     *     RequestContext,
     * } from '\@vendure/core';
     *
     * export class ErpPriceCalculationStrategy implements OrderItemPriceCalculationStrategy {
     *     calculateUnitPrice(ctx: RequestContext, productVariant: ProductVariant): PriceCalculationResult {
     *         return { price: productVariant.listPrice, priceIncludesTax: productVariant.listPriceIncludesTax };
     *     }
     *
     *     async calculateLinePrices(ctx: RequestContext, order: Order, lines: LinePriceCalculationInput[]) {
     *         const quotes = await erpClient.priceLines(
     *             lines.map(line => ({ sku: line.productVariant.sku, quantity: line.quantity })),
     *         );
     *         return quotes.map(quote => ({ price: quote.totalInCents, priceIncludesTax: quote.grossPrices }));
     *     }
     * }
     * ```
     *
     * @since 3.9.0
     */
    calculateLinePrices?(
        ctx: RequestContext,
        order: Order,
        lines: LinePriceCalculationInput[],
    ): Array<LinePriceResult | undefined> | Promise<Array<LinePriceResult | undefined>>;
}

/**
 * @description
 * The price of a whole line, returned by `OrderItemPriceCalculationStrategy.calculateLinePrices`.
 * `price` is the line total before any discount. The optional `adjustments` and `charges` are the
 * line's own discounts and charges, such as an ERP's discount conditions and its freight or
 * deposit surcharges. Vendure stores them as separate parts, as they are given, and each answer
 * replaces the parts of the previous one. A line priced without a quote has none.
 *
 * Every amount is a line total, an integer in the smallest unit of the configured
 * {@link MoneyStrategy} precision, in the same basis as `price`: it includes tax when
 * `priceIncludesTax` is `true`.
 *
 * @docsCategory Orders
 * @docsPage OrderItemPriceCalculationStrategy
 * @since 4.0.0
 */
export interface LinePriceResult extends PriceCalculationResult {
    /**
     * @description
     * Discounts on the line, each zero or negative. A `PROMOTION` adjustment is a discount on the
     * line, which counts towards its discounted price. A `DISTRIBUTED_ORDER_PROMOTION` adjustment is
     * the line's share of an order-level discount, which counts towards its prorated price only.
     *
     * The `adjustmentSource` names the discount in the external system, for example `erp:HB00`.
     * It must not start with `PROMOTION:`, which marks the adjustments of Vendure's own
     * promotions. The promotions are applied after these discounts, so the order totals that their
     * conditions test include them.
     */
    adjustments?: LinePriceAdjustment[];
    /**
     * @description
     * Positive amounts on the line that are not part of its price, such as a deposit or a freight
     * charge spread over the items. They count towards the line's prorated price, not its
     * discounted price, and are left out of the order totals that promotions test and discount.
     * Each `adjustmentSource` must be unique within the line.
     */
    charges?: LinePriceCharge[];
}

/**
 * @description
 * A discount in a {@link LinePriceResult}.
 *
 * @docsCategory Orders
 * @docsPage OrderItemPriceCalculationStrategy
 * @since 4.0.0
 */
export interface LinePriceAdjustment {
    adjustmentSource: string;
    type: AdjustmentType.PROMOTION | AdjustmentType.DISTRIBUTED_ORDER_PROMOTION;
    description: string;
    amount: number;
}

/**
 * @description
 * A charge in a {@link LinePriceResult}. Without `taxLines` it is taxed like its line, and its tax
 * is part of the line's tax lines. With `taxLines` it is taxed on its own at those rates, such as
 * a deposit with a different rate. Its tax amounts come from the rates, or from
 * `TaxLineCalculationStrategy.calculateOrderTaxLines` when that returns them for the charge.
 *
 * @docsCategory Orders
 * @docsPage OrderItemPriceCalculationStrategy
 * @since 4.0.0
 */
export interface LinePriceCharge {
    adjustmentSource: string;
    description: string;
    amount: number;
    /**
     * @description
     * The charge's own tax rates. Each rate must be a finite number, zero or more. Without them,
     * the charge is taxed like its line; an empty array means the charge has no tax.
     */
    taxLines?: Array<{ description: string; taxRate: number }>;
}

/**
 * @description
 * One OrderLine passed to `OrderItemPriceCalculationStrategy.calculateLinePrices`.
 *
 * @docsCategory Orders
 * @since 3.9.0
 */
export interface LinePriceCalculationInput {
    orderLine: OrderLine;
    productVariant: ProductVariant;
    /**
     * @description
     * The OrderLine custom fields. Relation custom fields are only included if they are
     * `eager: true`. Values that `calculateLinePrices` writes here are stored on the OrderLine.
     */
    orderLineCustomFields: { [key: string]: any };
    quantity: number;
}
