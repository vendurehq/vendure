import { AdjustmentType, SurchargeSource } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import {
    OrderPricingStatus,
    PricedAdjustment,
    PricedCharge,
    PricedTaxLine,
    PricedTaxSummaryEntry,
    SurchargeType,
} from '../../common/order-pricing/order-price-snapshot-types';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { Market } from '../../entity/market/market.entity';
import { Order } from '../../entity/order/order.entity';
import { Promotion } from '../../entity/promotion/promotion.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { Store } from '../../entity/store/store.entity';

/**
 * @description
 * Why an Order is being priced:
 *
 * - `cart`: a change to what the customer asked for on an Order that isn't placed: its lines,
 *   coupon codes, addresses, shipping method, currency or surcharges. A deleted ShippingMethod
 *   that is removed from the active Orders is a `cart` run too, and so is the preview of the
 *   shipping prices for a set of lines (`testShippingMethod` and `testEligibleShippingMethods`).
 * - `recalculation`: the read-time pass on an active Order, when the configured
 *   {@link OrderRecalculationStrategy} reports it as stale. The shipping method and rate stay as
 *   they were chosen.
 * - `checkout`: the move to the `ArrangingPayment` state, priced once. The chosen shipping options
 *   are priced again, without switching methods. The customer pays exactly this result: nothing
 *   prices the Order while it is in `ArrangingPayment`. A strategy should report a chosen
 *   ShippingMethod that is no longer eligible, or a chosen option that is no longer offered, as a
 *   problem with the `shippingLineId` of its ShippingLine, such as `SHIPPING_METHOD_INELIGIBLE` or
 *   `SHIPPING_OPTION_UNAVAILABLE`. The default {@link OrderProcess} refuses the move on such a
 *   problem. A strategy that reports both sets `reportsShippingProblems`, as
 *   {@link DefaultOrderPricingStrategy} does; for any other strategy the default OrderProcess also
 *   checks the eligibility of the chosen methods itself. A refused move keeps
 *   the `checkout` result, and any coupons removed on the move stay removed, until the next run.
 * - `modification`: a change to a placed Order by `OrderModifier`. The strategy prices the lines
 *   that the modification adds or changes (`changedLineIds`). The other lines keep the list prices
 *   that the Order was placed with, even when the tax target changed, and the lines whose quantity
 *   it lowers keep their paid values (`keptLines`).
 * - `split`: a seller Order in a multi-vendor split, priced in the Store and Market of the
 *   Aggregate Order, which the seller Order belongs to. The strategy keeps the
 *   list prices of the aggregate Order and the prices of its shipping lines. Every later run on a
 *   seller Order through `OrderService`, such as one that adds a Surcharge, is a `split` run too.
 *   A modification of a seller Order is a `modification` run.
 *
 * A cancellation isn't a reason: Vendure prices it from the stored values, and calls
 * {@link OrderPricingStrategy}`.priceCancellation` when the strategy has one.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export type OrderPricingReason = 'cart' | 'recalculation' | 'checkout' | 'modification' | 'split';

/**
 * @description
 * How a pricing run treats shipping and the promotions already on the Order.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export interface OrderPricingOptions {
    /**
     * @description
     * Whether the shipping method & rate should be re-evaluated — which may swap the Order's
     * shipping method to a different eligible one. Defaults to `true`.
     */
    recalculateShipping?: boolean;
    /**
     * @description
     * When `recalculateShipping` is `false` (the chosen shipping method & rate are left
     * untouched), this controls whether shipping *promotions* are still re-tested and their
     * adjustments cleared/re-applied. Defaults to the value of `recalculateShipping`, so
     * callers that freeze shipping entirely (e.g. order modification) are unaffected, while
     * read-time recalculation can drop a now-inactive shipping promotion's discount without
     * re-selecting the method.
     */
    recalculateShippingPromotions?: boolean;
    /**
     * @description
     * When `true`, the Promotions already applied to the Order are frozen: their conditions are
     * not re-tested, the existing Adjustments on the OrderLines and ShippingLines are left in
     * place, and `Order.promotions` is not re-built. Only taxes, prices and (unless
     * `recalculateShipping` is `false`) the shipping rate are re-calculated.
     *
     * This is what `modifyOrder` uses to keep the discounts an Order was paid with, see
     * {@link PromotionFreezeStrategy}. The caller is responsible for the Order's `promotions`
     * relation being loaded, since it is kept rather than re-built.
     *
     * The OrderLines keep their discount amounts, so units added to an existing OrderLine get no
     * discount. The shipping discounts are capped at the new shipping price, so a cheaper rate
     * cannot make shipping negative.
     *
     * @default false
     * @since 4.0.0
     */
    freezePromotions?: boolean;
    /**
     * @description
     * Asks the TaxLineCalculationStrategy again for the tax rates of every OrderLine of a placed
     * Order, including the lines that did not change. Use it when the tax may differ for an
     * unchanged line, for example after a change of address. Defaults to `false`, so a placed
     * Order keeps the tax rates it was paid with. A cart always takes the current rates.
     *
     * The same applies to the ShippingLines and Surcharges of a placed Order: a ShippingLine that
     * keeps its ShippingMethod and option keeps the rates it was paid with. A ShippingLine or
     * Surcharge whose value is unchanged also keeps the tax amounts it was paid with, even when
     * `calculateOrderTaxLines` now answers differently.
     *
     * @since 3.9.0
     */
    recalculateTax?: boolean;
}

/**
 * @description
 * What the customer asked for. `order` is a working copy: a detached `Order` with its lines,
 * shipping lines, surcharges, promotions and customer. Saving it, or any of its parts, throws.
 * Its surcharges are the ones an admin or plugin added (`source` `INTENT`): the strategy's own
 * parts from the last run aren't in it. Nor are the charges and non-promotion adjustments that the
 * strategy added to its lines and shipping lines (`source` `PRICING`, see {@link PricedPartSource}):
 * they hold the stored values without them. Each line has its `appliedPriceList`, the
 * {@link PriceList} that its `listPrice` comes from, or `null`. Pricing a line again sets it from the
 * `metadata.appliedPriceList` of the new price; Vendure stores the value the line has at the end.
 *
 * @docsCategory orders
 * @docsPage OrderPricingStrategy
 * @since 4.0.0
 */
export interface OrderPricingInput {
    order: Order;
    /**
     * The lines the caller changed. A hint: a step may price only these.
     */
    changedLineIds: ID[];
    /**
     * The caller set the shipping methods. The chosen options are priced even when
     * `options.recalculateShipping` is false (an order modification that keeps shipping).
     */
    shippingSelectionChanged?: boolean;
    /**
     * Why the Order is being priced.
     */
    reason: OrderPricingReason;
    options: OrderPricingOptions;
    /**
     * The lines of a placed Order whose quantity a modification lowers, with their stored values
     * after the removed units were cancelled. A kept line keeps the per-unit value that was paid,
     * with the cumulative rounding of a cancellation: the strategy returns it as it is, unless
     * `options.recalculateTax` is set, the tax target changed, or the promotions change the
     * line. Missing on other runs.
     */
    keptLines?: ReadonlyArray<Readonly<OrderLinePriceResult>>;
    /**
     * Line prices that an outer layer got from an external system, such as an ERP, for the strategy
     * it wraps. Vendure never sets it. {@link DefaultOrderPricingStrategy} prices each line it prices
     * in step 1 from its entry, in place of `orderOptions.orderItemPriceCalculationStrategy`, and
     * then applies the promotions and the tax to it. When it is given, the default prices every line
     * of an Order that isn't placed on every run, and every line of a placed Order whenever a line
     * changes; a line without an entry is priced by the OrderItemPriceCalculationStrategy, and has
     * no discounts or charges of its own. A `modification` run prices only the lines it changes,
     * and a `split` run none. The lines of a kit are priced from their kit, never from an entry.
     *
     * The discounts and charges of an entry stay on the line, marked `keep`, until the line is
     * priced again. A run without `linePrices` that prices the line again, for example after the
     * external system timed out, removes them, so they never stay with a price they don't belong
     * to. Its other discounts and charges stay.
     *
     * @since 4.0.0
     */
    linePrices?: ExternalLinePrice[];
    /**
     * What was paid before this run, read-only. Vendure sets it only on the `split` run that
     * creates a seller Order: `lines` holds the lines of the aggregate Order as they were stored,
     * with the ids of the seller Order's copies. A strategy can keep these values, or ask an
     * external system for the seller's own prices. Later `split` runs on the seller Order have
     * none: its lines then carry the stored values. A caller of `OrderService.repriceOrder` may
     * pass its own. Missing on other runs.
     */
    previous?: Readonly<OrderPricingPrevious>;
    /**
     * The promotions that may apply, as loaded by core (active in the store, without the ones
     * that reached their usage limits).
     */
    promotions: Promotion[];
    /**
     * A stable hash of the intent: everything the run reads from the Order and the request, and the
     * inputs of the run itself. Vendure runs the strategy on every pricing run, also when a request
     * prices the same Order twice with the same intent. A strategy that asks an external system can
     * use the fingerprint as the key of its own cache, so that it asks once per request and intent:
     *
     * ```ts
     * async priceOrder(ctx: RequestContext, input: OrderPricingInput) {
     *     // requestCache is the RequestContextCacheService, from the Injector in init()
     *     const quotes = await this.requestCache.get(ctx, `erp-quotes:${input.fingerprint}`, () =>
     *         erpClient.priceLines(input.order.lines),
     *     );
     *     return this.inner.priceOrder(ctx, { ...input, linePrices: toLinePrices(quotes) });
     * }
     * ```
     *
     * The cache keeps the promise, so a failed call stays cached, and every later run of the request
     * gets the same error. To ask again on the next run instead, catch the error, remove the entry
     * with `requestCache.delete(ctx, key)` and rethrow it.
     *
     * The value is computed before the run, from the Order as the strategy receives it.
     */
    fingerprint: string;
    /**
     * The Store of the Order. Missing only for an Order of a context without a Store.
     *
     * @since 4.0.0
     */
    store?: Store;
    /**
     * The Market of the Order, in which it is priced: its currency, `pricesIncludeTax` and tax
     * settings. Missing only for an Order which has no Market yet and a context without one.
     *
     * @since 4.0.0
     */
    market?: Market;
    /**
     * The SalesChannel of the Order. Missing only for an Order of a context without one.
     *
     * @since 4.0.0
     */
    salesChannel?: SalesChannel;
    /**
     * The {@link Seller} of a seller Order, which holds the lines of that Seller split from its
     * aggregate Order. It is priced in the Store and Market of the aggregate Order. Missing for any
     * other Order.
     *
     * @since 4.0.0
     */
    seller?: Seller;
}

/**
 * @description
 * The price of a whole OrderLine, for its quantity, from an external system such as an ERP: see
 * `OrderPricingInput.linePrices`. Use it when the system prices a line as a total that no whole
 * unit price reproduces: at precision 2, 20 units at 1.235 each are `{ price: 2470 }`, and the
 * unit price shown for the line is the rounded 1.24.
 *
 * Every amount is a line total, an integer in the smallest unit of the configured
 * {@link MoneyStrategy} precision, in the basis of `priceIncludesTax`.
 *
 * The line's own discounts and charges, such as an ERP's discount conditions and its freight or
 * deposit surcharges, are stored as separate parts, as they are given. They stay on the line,
 * also in a later run that doesn't price it, until the line gets a new price (see `keep` on
 * {@link PricedAdjustment}). The promotions are applied after them, so the order totals that
 * their conditions test include the discounts, and not the charges.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export interface ExternalLinePrice {
    orderLineId: ID;
    /** The line total before any discount. A non-negative integer. */
    price: number;
    priceIncludesTax: boolean;
    /**
     * As in a {@link PriceCalculationResult}: the line records `metadata.appliedPriceList` as its
     * `appliedPriceList`.
     */
    metadata?: Record<string, any>;
    /**
     * Discounts on the line, each zero or negative. A `PROMOTION` adjustment is a discount on the
     * line, which counts towards its discounted price. A `DISTRIBUTED_ORDER_PROMOTION` adjustment is
     * the line's share of an order-level discount, which counts towards its prorated price only.
     * The `adjustmentSource` names the discount in the external system, for example `erp:HB00`. It
     * must not start with `PROMOTION:`, which marks the adjustments of Vendure's own promotions.
     */
    adjustments?: Array<{
        adjustmentSource: string;
        type: AdjustmentType.PROMOTION | AdjustmentType.DISTRIBUTED_ORDER_PROMOTION;
        description: string;
        amount: number;
    }>;
    /**
     * Positive amounts on the line that are not part of its price, such as a deposit or a freight
     * charge spread over the items. They count towards the line's prorated price, not its
     * discounted price. Each `adjustmentSource` must be unique within the line. Without `taxLines`
     * a charge is taxed like its line; with them it is taxed on its own at those rates (each a
     * finite number, zero or more), and an empty array means no tax.
     */
    charges?: Array<{
        adjustmentSource: string;
        description: string;
        amount: number;
        taxLines?: Array<{ description: string; taxRate: number }>;
    }>;
}

/**
 * @description
 * What was paid before a pricing run: see `OrderPricingInput.previous`.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export interface OrderPricingPrevious {
    lines: ReadonlyArray<Readonly<OrderLinePriceResult>>;
}

/**
 * @description
 * The units of one line that a cancellation removes.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export interface CancelledOrderLine {
    orderLineId: ID;
    quantity: number;
}

/**
 * @description
 * A cancellation of a placed order: the cancelled units, and whether its shipping is cancelled.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export interface OrderCancellationInput {
    lines: CancelledOrderLine[];
    cancelShipping: boolean;
}

/**
 * @description
 * The priced values of one line of an Order: its list price, discounts, charges and tax lines.
 *
 * @docsCategory orders
 * @docsPage OrderPricingStrategy
 * @since 4.0.0
 */
export interface OrderLinePriceResult {
    orderLineId: ID;
    linePrice: number;
    linePriceWithTax: number;
    /**
     * Zero or negative, each a line total with its gross amount. Item-level (`PROMOTION`)
     * adjustments and distributed shares.
     */
    adjustments: PricedAdjustment[];
    /**
     * Positive amounts on the line that aren't part of its price, such as a deposit. A charge that
     * the line didn't have when the run started, nor got from a quote, is the strategy's own:
     * Vendure marks it `PRICING` and leaves it out of the next run's input, so the strategy
     * returns it on every run. The same applies to a non-promotion adjustment, and to a
     * non-promotion discount of a shipping line. See {@link PricedPartSource}.
     */
    charges: PricedCharge[];
    /**
     * The tax of the line's prorated value, without the tax of a charge that has its own tax
     * lines. Their amounts and those of the charges' tax lines add up to
     * `proratedLinePriceWithTax - proratedLinePrice`.
     */
    taxLines: PricedTaxLine[];
    /**
     * For display only. Never read back into a calculation. The prorated unit prices include the
     * line's charges, as `proratedLinePrice` does; the unit and discounted unit prices don't. A
     * strategy that adds a charge or an adjustment to a line must return the prorated unit prices
     * without those parts: Vendure adds their per-unit value. Including them counts them twice.
     */
    unitPrice: number;
    unitPriceWithTax: number;
    discountedUnitPrice: number;
    discountedUnitPriceWithTax: number;
    proratedUnitPrice: number;
    proratedUnitPriceWithTax: number;
}

/**
 * @description
 * The priced values of one shipping line of an Order: its price, discounts and tax lines.
 *
 * @docsCategory orders
 * @docsPage OrderPricingStrategy
 * @since 4.0.0
 */
export interface ShippingLinePriceResult {
    shippingLineId: ID;
    price: number;
    priceWithTax: number;
    discounts: PricedAdjustment[];
    taxLines: PricedTaxLine[];
}

/**
 * @description
 * The priced values of one surcharge of an Order, including the surcharges that the strategy
 * adds itself, such as a rounding surcharge.
 *
 * @docsCategory orders
 * @docsPage OrderPricingStrategy
 * @since 4.0.0
 */
export interface SurchargePriceResult {
    /**
     * The ID of a surcharge of `order`, which an admin or plugin added. A surcharge that isn't
     * saved yet has a temporary ID in the working copy. Missing for a part the strategy adds,
     * such as a `rounding` surcharge.
     */
    surchargeId?: ID;
    /**
     * Who owns the surcharge. Vendure sets it on the result: `INTENT` for a surcharge of `order`,
     * `PRICING` for a part the strategy adds. A strategy may change the tax of an `INTENT`
     * surcharge, never its price. Each run replaces the values of the `PRICING` surcharges, so a
     * strategy returns its parts on every run. They keep their IDs while it returns as many.
     */
    source?: SurchargeSource;
    type: SurchargeType;
    description: string;
    sku: string;
    price: number;
    priceWithTax: number;
    taxLines: PricedTaxLine[];
}

/**
 * @description
 * An order-level discount and the total of its shares over the lines. Zero or negative. Vendure
 * checks that the `DISTRIBUTED_ORDER_PROMOTION` adjustments of the lines add up to `amount`,
 * counting each in net, in gross, or in its line's price basis (where a share was converted from
 * the Store's price basis to the line's). In the result of `priceCancellation`, `amount` is the
 * discount left on the lines after the cancellation, without the shares of the cancelled units.
 *
 * @docsCategory orders
 * @docsPage OrderPricingStrategy
 * @since 4.0.0
 */
export interface OrderLevelDiscount {
    adjustmentSource: string;
    amount: number;
}

/**
 * @description
 * The codes of the pricing problems that Vendure reports itself. A strategy may use its own codes
 * too, such as `ERP_ITEM_REJECTED`.
 *
 * @since 4.0.0
 * @docsCategory orders
 */
export const OrderPricingProblemCode = {
    /** The strategy failed, and the prices are an estimate. See {@link EstimateOnErrorLayer}. */
    PRICING_UNAVAILABLE: 'PRICING_UNAVAILABLE',
    /** The `rounding` surcharges add up to more than `orderOptions.roundingPartLimit`. */
    ROUNDING_LIMIT_EXCEEDED: 'ROUNDING_LIMIT_EXCEEDED',
    /** The chosen ShippingMethod of a shipping line is not eligible for the Order. */
    SHIPPING_METHOD_INELIGIBLE: 'SHIPPING_METHOD_INELIGIBLE',
    /** The chosen shipping option of a shipping line is no longer offered. */
    SHIPPING_OPTION_UNAVAILABLE: 'SHIPPING_OPTION_UNAVAILABLE',
    /**
     * A line that `afterPricing` added has fewer units than the strategy asked for, or, on a line
     * with `customerCanChangeQuantity`, than the customer's quantity, because of the saleable stock
     * or the order limits. The prices stay final, and the message is shown in the
     * Shop API.
     */
    LINE_QUANTITY_LIMITED: 'LINE_QUANTITY_LIMITED',
} as const;

/**
 * @description
 * A part of the Order that a pricing run couldn't price, or a check of its result that failed.
 * The problems of the last run are stored on `Order.pricingProblems`.
 *
 * @since 4.0.0
 * @docsCategory orders
 */
export interface OrderPricingProblem {
    /**
     * Set when the problem is with one OrderLine.
     */
    orderLineId?: ID;
    /**
     * Set when a chosen shipping option could not be priced.
     */
    shippingLineId?: ID;
    /**
     * A machine-readable reason, such as one of {@link OrderPricingProblemCode}.
     */
    code: string;
    /**
     * A description of the problem for people. It is returned by the Shop API as well as the Admin
     * API, so it is shown to the customer: don't include internal details, such as an external
     * system's error text.
     */
    message: string;
}

/**
 * @description
 * The parts of a priced order, never the totals. Vendure derives the discounted and prorated
 * values and every order total from them.
 *
 * @docsCategory orders
 * @docsPage OrderPricingStrategy
 * @since 4.0.0
 */
export interface OrderPriceResult {
    lines: OrderLinePriceResult[];
    shippingLines: ShippingLinePriceResult[];
    surcharges: SurchargePriceResult[];
    promotions: Promotion[];
    /**
     * The order-level discounts. When given, Vendure checks that the shares of each add up to it.
     */
    orderLevelDiscounts?: OrderLevelDiscount[];
    /**
     * When missing, Vendure groups the tax lines by description, rate and code.
     */
    taxSummary?: PricedTaxSummaryEntry[];
    status: OrderPricingStatus;
    meta?: Record<string, any>;
    problems?: OrderPricingProblem[];
}

/**
 * @description
 * A line that {@link OrderPricingStrategy}.afterPricing wants on the order. The strategy owns the
 * line: its `pricingKey` is unique within the order, and the strategy gives the line its price
 * on each run, for example 0 for a free gift.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export interface OrderPricingLineToAdd {
    /**
     * Marks the line as the strategy's own. Vendure adds a line with a given key at most once per
     * order, even when two requests add it at the same time. When the order's line with this key
     * has another `productVariantId`, Vendure replaces it.
     */
    pricingKey: string;
    productVariantId: ID;
    /**
     * When the order already has a line with this `pricingKey`, Vendure sets its quantity to this,
     * unless the line has `customerCanChangeQuantity: true`: then this is only the quantity of a
     * new line, and the line keeps its quantity after that. A quantity of 0 removes the line.
     * Vendure limits the quantity to the saleable stock of the
     * ProductVariant and to the `orderLineItemsLimit` and `orderItemsLimit`. When it adds fewer
     * units than asked for, it logs a warning and stores a `LINE_QUANTITY_LIMITED` pricing problem.
     */
    quantity: number;
    /**
     * When the order already has a line with this `pricingKey`, Vendure updates its custom fields
     * with these. The customer may change the custom fields of the line in the Shop API, so return
     * the fields that the strategy needs to keep on every run.
     */
    customFields?: { [key: string]: any };
    /**
     * Whether the customer may remove the line in the Shop API. A removal is recorded in
     * `refusedPricingKeys`, so the line isn't added again. When `false`, a Shop API removal returns
     * an `OrderLineChangeNotAllowedError`, and `removeAllOrderLines` keeps the line and returns the
     * Order. The Admin API isn't limited by this.
     *
     * @default true
     */
    customerCanRemove?: boolean;
    /**
     * Whether the customer may change the quantity of the line in the Shop API. When `false`, a Shop
     * API quantity change returns an `OrderLineChangeNotAllowedError`. The Admin API isn't limited
     * by this.
     *
     * When `true`, the `quantity` is only used when Vendure adds the line. After that, the line
     * keeps the quantity it has, limited by the stock and the order limits, and Vendure ignores the
     * `quantity` returned for it. To set the quantity of the line again, return
     * `customerCanChangeQuantity: false`, or remove the line.
     *
     * @default false
     */
    customerCanChangeQuantity?: boolean;
}

/**
 * @description
 * The changes that {@link OrderPricingStrategy}.afterPricing returns.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export interface OrderPricingLineChanges {
    /**
     * The strategy's lines that the order should have. A line that is already there with the same
     * key and quantity is left as it is.
     */
    addLines?: OrderPricingLineToAdd[];
    /**
     * The `pricingKey`s of the strategy's lines to remove. A key with no line is ignored.
     */
    removeLines?: string[];
}

/**
 * @description
 * The extra input that {@link OrderPricingStrategy}.afterPricing gets.
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export interface OrderPricingAfterPricingInput {
    /**
     * The `pricingKey`s of the strategy's lines that the customer removed. For information only:
     * keep returning a refused key in `addLines` while the order qualifies for the line, and
     * Vendure leaves it out. Once `afterPricing` no longer returns the key in `addLines`, Vendure
     * forgets the refusal, so the line can be added again later. A strategy that drops refused
     * keys itself makes Vendure forget the refusal, and the line comes back on the next run.
     */
    refusedPricingKeys: string[];
}

/**
 * @description
 * Prices an order. Vendure calls it whenever the order needs pricing, then works out the totals,
 * checks that the parts add up and stores the snapshot.
 *
 * Each method may return a value or a promise. A layer that wraps another strategy should
 * `await` the inner call, and declare its method `async`.
 *
 * :::info
 *
 * This is configured via the `orderOptions.orderPricingStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * @docsCategory orders
 * @since 4.0.0
 */
export interface OrderPricingStrategy extends InjectableStrategy {
    priceOrder(ctx: RequestContext, input: OrderPricingInput): OrderPriceResult | Promise<OrderPriceResult>;

    /**
     * @description
     * Whether the `checkout` run reports a chosen ShippingMethod that is no longer eligible, and a
     * chosen option that is no longer offered, as problems of their ShippingLines
     * (`SHIPPING_METHOD_INELIGIBLE` and `SHIPPING_OPTION_UNAVAILABLE`). When it isn't `true`, the
     * default {@link OrderProcess} checks the eligibility of the chosen methods itself before the
     * move to `ArrangingPayment`.
     *
     * A layer over a strategy that reports them reports them too, unless the layer sets its own
     * value. A layer whose `priceOrder()` returns its own result without calling `inner` sets it to
     * `false`, so that the OrderProcess checks the shipping itself.
     *
     * @since 4.0.0
     */
    readonly reportsShippingProblems?: boolean;

    /**
     * @description
     * Optional. The largest total of the `rounding` surcharges that the run of `order` may return,
     * in stored money units. `limit` is `orderOptions.roundingPartLimit`, or when that isn't set,
     * one of the currency's smallest units per tax line on the Order. Over the result, Vendure
     * stores the prices as an `estimate` with a `ROUNDING_LIMIT_EXCEEDED` pricing problem.
     *
     * Use it when the limit depends on the Order, for example on its currency. `order` is the
     * priced working copy: it has its lines, shipping lines, surcharges, currency and totals, but
     * not its Stores, payments, fulfillments, modifications or seller Orders. Read the Store from
     * the RequestContext.
     *
     * @example
     * ```ts
     * export class CashRoundingLayer extends StrategyLayer.passThrough<OrderPricingStrategy>() {
     *     static priority = 500;
     *
     *     roundingPartLimit(ctx: RequestContext, order: Order, limit: number) {
     *         return order.currencyCode === CurrencyCode.CHF ? 2 : limit;
     *     }
     * }
     * ```
     *
     * @since 4.0.0
     */
    roundingPartLimit?(ctx: RequestContext, order: Order, limit: number): number | Promise<number>;

    /**
     * @description
     * Optional. Prices a cancellation of a placed order, for example for tax caps, a maximum tax
     * per document, refunds priced by a tax engine or an ERP's credit memo. It gets the stored
     * parts of the order (`previous`) and the cancellation, and returns the parts of the order
     * after it. Vendure stores the difference of each cancelled line as the value of the
     * cancellation.
     *
     * The result must contain every part of `previous`, each once: every line, shipping line and
     * surcharge. It can't add a part, such as a cancellation fee. A line with no units left must
     * be 0 in every value: its price, adjustments, charges and tax lines, including each tax line's `taxBase`. When
     * `cancellation.cancelShipping` is true, every shipping line must come to 0, for example with
     * a discount. The `orderLevelDiscounts` of the result, when given, are the discounts left on
     * the lines after the cancellation. The shares of each order-level discount on the lines of the
     * result and the shares that the cancelled units take with them must add up to its shares in
     * `previous`, net and gross. So a result that changes a share on a line without cancelled
     * units, or adds a share the order didn't have, is refused. Vendure refuses a result that breaks these rules, and checks it as
     * it checks a pricing run. It returns a `CancellationWouldIncreaseTotalError` when the result raises the
     * order's `totalWithTax` or the value of any line. A thrown error leaves the order untouched.
     *
     * The method must only calculate. It can run for a cancellation that is never stored: a
     * `dryRun` of an order modification, or a cancellation that a refused state transition or a
     * later error rolls back. So it must not write to the database or create documents in an
     * external system. Post a credit memo or a tax refund from an event subscriber or a job once
     * the cancellation is stored, for example on the `OrderLineEvent` of type `cancelled`.
     *
     * Without this method, Vendure keeps the paid value of each unit, with cumulative rounding, and
     * calls nothing external. `priceOrder` is never called for a cancellation, and
     * `priceCancellation` is called once per cancellation.
     *
     * The tax lines returned for a line with units left are the paid tax of those units. When the
     * tax amounts come from `TaxLineCalculationStrategy.calculateOrderTaxLines()`, later price
     * calculations of the placed order keep them while the line is unchanged.
     *
     * `order` is a working copy of the order with the quantities before the cancellation. Its price
     * fields are computed for pricing, so read the paid values from `previous`. It has its `lines`
     * with their `productVariant`, its `shippingLines` with their `shippingMethod`, its
     * `surcharges`, `customer` and `promotions`.
     */
    priceCancellation?(
        ctx: RequestContext,
        order: Order,
        cancellation: OrderCancellationInput,
        previous: OrderPriceResult,
    ): OrderPriceResult | Promise<OrderPriceResult>;

    /**
     * @description
     * Optional. Adds or removes lines that the strategy owns, such as the free goods an ERP
     * determines. Vendure calls it after it has stored the prices of an active or Draft order, with
     * the order and the result of the run. It isn't called for a placed order, for an order
     * modification, or when the result's `status` is `estimate`.
     *
     * The method returns the changes instead of making them. Vendure applies them in the same
     * transaction, prices the order once more and calls `afterPricing` again. If it still returns
     * changes, Vendure logs a warning and leaves them unapplied, so the method must return the same
     * lines once the order has them. Each added line has a `pricingKey` that is unique within the
     * order. The next pricing run includes the line, so `priceOrder` gives it its price.
     *
     * Return every line the order qualifies for, including the ones the customer removed. When the
     * customer removes one of these lines, Vendure records its key in `input.refusedPricingKeys`
     * and drops it from `addLines`, so a removed gift stays removed. The refusal lasts while the
     * method keeps returning the key. Each line says what the customer may do with it in the Shop
     * API: by default the customer may remove it but not change its quantity. A line the customer
     * may change keeps its quantity once it is added, so the returned `quantity` only sets the
     * quantity of a new line. The customer's `addItemToOrder` never adds units to one of these
     * lines.
     *
     * `order` has its `lines` with their `productVariant`, its `shippingLines` and its
     * `surcharges`, and its stored prices, including `pricingMeta`.
     */
    afterPricing?(
        ctx: RequestContext,
        order: Order,
        result: OrderPriceResult,
        input: OrderPricingAfterPricingInput,
    ): OrderPricingLineChanges | undefined | Promise<OrderPricingLineChanges | undefined>;
}
