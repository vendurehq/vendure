/* eslint-disable */
// Test-only. A verbatim copy of the v3 price getters of OrderLine, ShippingLine and Surcharge
// (origin/major before OSS-1816), without the entity decorators. `price-arithmetic.spec.ts`
// compares the pure functions against these, so the check still means something now that the
// entity getters call the pure functions. P3 (OSS-1819) deletes this file with the getters.
import { Adjustment, AdjustmentType, Discount, TaxLine } from '@vendure/common/lib/generated-types';
import { summate } from '@vendure/common/lib/shared-utils';

import { roundMoney } from '../round-money';
import {
    applyTaxShare,
    convertTaxBasis,
    getTaxShare,
    grossPriceOf,
    hasTaxAmounts,
    netPriceOf,
    StoredTaxLine,
    sumTaxAmounts,
} from '../tax-utils';

export class V3OrderLine {
    [key: string]: any;

    constructor(input: object) {
        Object.assign(this, input);
    }

    /**
     * @description
     * The price of a single unit, excluding tax and discounts.
     */
    get unitPrice(): number {
        return this.getPrice(false, 1);
    }

    /**
     * @description
     * The price of a single unit, including tax but excluding discounts.
     */
    get unitPriceWithTax(): number {
        return this.getPrice(true, 1);
    }

    /**
     * @description
     * Non-zero if the `unitPrice` has changed since it was initially added to Order.
     */
    get unitPriceChangeSinceAdded(): number {
        const { initialListPrice, listPriceIncludesTax } = this;
        const initialPrice = listPriceIncludesTax
            ? netPriceOf(initialListPrice, this.taxRate)
            : initialListPrice;
        return roundMoney(this.withTaxBasis(this.listPrice, false) - initialPrice);
    }

    /**
     * @description
     * Non-zero if the `unitPriceWithTax` has changed since it was initially added to Order.
     */
    get unitPriceWithTaxChangeSinceAdded(): number {
        const { initialListPrice, listPriceIncludesTax } = this;
        const initialPriceWithTax = listPriceIncludesTax
            ? initialListPrice
            : grossPriceOf(initialListPrice, this.taxRate);
        return roundMoney(this.withTaxBasis(this.listPrice, true) - initialPriceWithTax);
    }

    /**
     * @description
     * The price of a single unit including discounts, excluding tax.
     *
     * If Order-level discounts have been applied, this will not be the
     * actual taxable unit price (see `proratedUnitPrice`), but is generally the
     * correct price to display to customers to avoid confusion
     * about the internal handling of distributed Order-level discounts.
     */
    get discountedUnitPrice(): number {
        return this.getPrice(false, 1, AdjustmentType.PROMOTION);
    }

    /**
     * @description
     * The price of a single unit including discounts and tax
     */
    get discountedUnitPriceWithTax(): number {
        return this.getPrice(true, 1, AdjustmentType.PROMOTION);
    }

    /**
     * @description
     * The actual unit price, taking into account both item discounts _and_ prorated (proportionally-distributed)
     * Order-level discounts. This value is the true economic value of a single unit in this OrderLine, and is used in tax
     * and refund calculations.
     */
    get proratedUnitPrice(): number {
        return this.getPrice(false, 1, 'all');
    }

    /**
     * @description
     * The `proratedUnitPrice` including tax.
     */
    get proratedUnitPriceWithTax(): number {
        return this.getPrice(true, 1, 'all');
    }

    get unitTax(): number {
        return this.unitPriceWithTax - this.unitPrice;
    }

    get proratedUnitTax(): number {
        return this.proratedUnitPriceWithTax - this.proratedUnitPrice;
    }

    get taxRate(): number {
        return summate(this.taxLines, 'taxRate');
    }

    /**
     * @description
     * The total price of the line excluding tax and discounts.
     */
    get linePrice(): number {
        return this.getPrice(false, this.quantity);
    }

    /**
     * @description
     * The total price of the line including tax but excluding discounts.
     */
    get linePriceWithTax(): number {
        return this.getPrice(true, this.quantity);
    }

    /**
     * @description
     * The price of the line including discounts, excluding tax.
     */
    get discountedLinePrice(): number {
        return this.getPrice(false, this.quantity, AdjustmentType.PROMOTION);
    }

    /**
     * @description
     * The price of the line including discounts and tax.
     */
    get discountedLinePriceWithTax(): number {
        return this.getPrice(true, this.quantity, AdjustmentType.PROMOTION);
    }

    get discounts(): Discount[] {
        const priceIncludesTax = this.listPriceIncludesTax;
        // Group discounts together, so that it does not list a new
        // discount row for each item in the line
        const groupedDiscounts = new Map<string, Discount>();
        // See `quantityBasisFor()` for the quantity basis used per adjustment type. A
        // quantity of 0 (e.g. a fully-cancelled line added by an OrderModification, which keeps
        // `orderPlacedQuantity` at 0 too, per #5097) has no units left to hold a discount,
        // regardless of what the stored adjustment amount is.
        for (const adjustment of this.adjustments) {
            const discountGroup = groupedDiscounts.get(adjustment.adjustmentSource);
            const lineAdjustmentAmount =
                this.quantity === 0
                    ? 0
                    : (adjustment.amount / this.quantityBasisFor(adjustment)) * this.quantity;
            const amount = this.withTaxBasis(lineAdjustmentAmount, false);
            const amountWithTax = this.withTaxBasis(lineAdjustmentAmount, true);
            if (discountGroup) {
                discountGroup.amount += amount;
                discountGroup.amountWithTax += amountWithTax;
            } else {
                groupedDiscounts.set(adjustment.adjustmentSource, {
                    ...(adjustment as Omit<Adjustment, '__typename'>),
                    amount: roundMoney(amount),
                    amountWithTax: roundMoney(amountWithTax),
                });
            }
        }
        return [...groupedDiscounts.values()];
    }

    /**
     * @description
     * The total tax on this line.
     */
    get lineTax(): number {
        return this.linePriceWithTax - this.linePrice;
    }

    /**
     * @description
     * The actual line price, taking into account both item discounts _and_ prorated (proportionally-distributed)
     * Order-level discounts. This value is the true economic value of the OrderLine, and is used in tax
     * and refund calculations.
     */
    get proratedLinePrice(): number {
        return this.getPrice(false, this.quantity, 'all');
    }

    /**
     * @description
     * The `proratedLinePrice` including tax.
     */
    get proratedLinePriceWithTax(): number {
        return this.getPrice(true, this.quantity, 'all');
    }

    /**
     * @description
     * The tax-inclusive value of this line in refund order: each earlier cancellation at the value it
     * was recorded with, followed by the remaining units at their current price. Refunds of these
     * parts add up to exactly what was paid. Returns an empty array for lines that have neither a
     * quote from `calculateLinePrices` nor absolute tax amounts, whose refunds use
     * `proratedUnitPriceWithTax`. Requires the `cancellationLines` relation.
     *
     * @internal
     */
    getRefundPriceParts(): Array<{ priceWithTax: number; quantity: number }> {
        if (!this.isQuoted() && !hasTaxAmounts(this.taxLines)) {
            return [];
        }
        const parts = (this.cancellationLines ?? [])
            .slice()
            .sort(
                (a, b) =>
                    a.createdAt.getTime() - b.createdAt.getTime() || String(a.id).localeCompare(String(b.id)),
            )
            .map(({ priceWithTax, quantity }) => ({ priceWithTax, quantity }));
        if (this.quantity > 0) {
            parts.push({ priceWithTax: this.proratedLinePriceWithTax, quantity: this.quantity });
        }
        return parts;
    }

    get proratedLineTax(): number {
        return this.proratedLinePriceWithTax - this.proratedLinePrice;
    }

    /**
     * @description
     * Converts a promotion amount in the tax basis of the Channel to the tax basis of the quote from
     * `calculateLinePrices`, rounded once on the line total. Lines without a quote return the amount
     * unchanged.
     *
     * @internal
     */
    getAdjustmentAmount(amount: number, includesTax: boolean): number {
        // A line without a quote stores the promotion amount as the action returned it, without
        // converting its tax basis, as before 3.9.
        if (!this.isQuoted()) {
            return amount;
        }
        if (includesTax === this.listPriceIncludesTax) {
            return roundMoney(amount);
        }
        // Promotions run while absolute tax amounts are detached (see OrderCalculator), so the
        // conversion always uses the rate.
        return roundMoney(
            includesTax ? netPriceOf(amount, this.taxRate) : grossPriceOf(amount, this.taxRate),
        );
    }

    /**
     * @description
     * The prorated line total in the tax basis of `listPrice`: the net total when `listPrice`
     * excludes tax, and the gross total when it includes tax. This is the value that the `amount`
     * of a {@link TaxLine} is a share of.
     *
     * @internal
     */
    getTaxableLineTotal(): number {
        return this.getPrice(!!this.listPriceIncludesTax, this.quantity, 'all');
    }

    addAdjustment(adjustment: Adjustment) {
        // We should not allow adding adjustments which would
        // result in a negative unit price
        const maxDiscount =
            (this.listPriceIncludesTax ? this.proratedLinePriceWithTax : this.proratedLinePrice) * -1;
        const limitedAdjustment: Adjustment = {
            ...adjustment,
            amount: Math.max(maxDiscount, adjustment.amount),
        };
        if (limitedAdjustment.amount !== 0) {
            this.adjustments = this.adjustments.concat(limitedAdjustment);
        }
    }

    /**
     * @description
     * Sets this line's quantity to `newQuantity`, rescaling its `PROMOTION`-type adjustments to
     * match. Used where a quantity reduction bypasses `OrderCalculator` recalculation (see
     * `OrderModifier.cancelOrderByOrderLines()`), to preserve the invariant that `PROMOTION`
     * amounts are stored scaled to the current quantity. Absolute tax amounts from a
     * TaxLineCalculationStrategy are rescaled to the new quantity in the same way.
     *
     * A `newQuantity` of 0 sets the quantity but leaves the adjustments untouched: the getters
     * short-circuit on an empty line either way, so scaling them to zero would only erase the
     * record of the discount that had applied, which plugins and accounting exports read back.
     */
    setQuantityRescalingAdjustments(newQuantity: number) {
        if (0 < newQuantity) {
            const scaleFactor = newQuantity / this.quantity;
            this.adjustments = (this.adjustments ?? []).map(adjustment =>
                adjustment.type === AdjustmentType.PROMOTION
                    ? { ...adjustment, amount: roundMoney(adjustment.amount * scaleFactor) }
                    : adjustment,
            );
        }
        this.quantity = newQuantity;
        this.rescaleTaxAmounts();
    }

    /**
     * Absolute tax amounts apply to the taxable total they were calculated for. When that total
     * changes without the TaxLineCalculationStrategy being called again, as in a partial
     * cancellation, this gives each TaxLine its share of the new total, so that the stored amounts
     * remain the tax of the line as it now is.
     */
    private rescaleTaxAmounts() {
        const taxLines = this.taxLines as StoredTaxLine[] | undefined;
        if (!taxLines || !hasTaxAmounts(taxLines)) {
            return;
        }
        const oldBase = taxLines[0].taxBase ?? 0;
        const newBase = this.getTaxableLineTotal();
        if (newBase === oldBase) {
            return;
        }
        const oldTotal = sumTaxAmounts(taxLines);
        // The same total that the price getters derive from the old amounts.
        const newTotal = oldBase ? roundMoney((newBase * oldTotal) / oldBase) : 0;
        let allocated = 0;
        this.taxLines = taxLines.map((taxLine, i) => {
            const amount =
                i === taxLines.length - 1
                    ? newTotal - allocated
                    : oldTotal
                      ? roundMoney((newTotal * (taxLine.amount ?? 0)) / oldTotal)
                      : 0;
            allocated += amount;
            return { ...taxLine, amount, taxBase: newBase };
        });
    }

    /**
     * Clears Adjustments from all OrderItems of the given type. If no type
     * is specified, then all adjustments are removed.
     */
    clearAdjustments(type?: AdjustmentType) {
        if (!type) {
            this.adjustments = [];
        } else {
            this.adjustments = this.adjustments ? this.adjustments.filter(a => a.type !== type) : [];
        }
    }

    /**
     * @description
     * Whether the line is priced from a quote returned by
     * `OrderItemPriceCalculationStrategy.calculateLinePrices`, rather than from its unit price.
     *
     * @internal
     */
    isQuoted(): boolean {
        return this.getQuote() != null;
    }

    /**
     * @description
     * The unit price that a promotion should discount, in the requested tax basis. For a line priced
     * by `OrderItemPriceCalculationStrategy.calculateLinePrices` this is the quote divided by its
     * quantity, before rounding, so a percentage discount matches the quoted line total. For other
     * lines it is `unitPrice` or `unitPriceWithTax`.
     *
     * @example
     * ```ts
     * const unitPrice = orderLine.getUnitPriceForPromotion(ctx.channel.pricesIncludeTax);
     * return -unitPrice * (args.discount / 100);
     * ```
     *
     * @since 3.9.0
     */
    getUnitPriceForPromotion(withTax: boolean): number {
        const quote = this.getQuote();
        if (quote) {
            return this.withTaxBasis(quote.price / quote.quantity, withTax);
        }
        return withTax ? this.unitPriceWithTax : this.unitPrice;
    }

    private getPrice(
        withTax: boolean,
        quantity: number,
        adjustments?: AdjustmentType.PROMOTION | 'all',
    ): number {
        const quote = this.getQuote();
        const quoted = quote != null;
        const amount = quote ? this.scaleAmount(quote.price, quantity, quote.quantity) : this.listPrice;
        let adjustmentTotal = 0;
        if (adjustments && this.quantity > 0) {
            for (const adjustment of this.adjustments ?? []) {
                if (adjustments === 'all' || adjustments === adjustment.type) {
                    const basis = this.quantityBasisFor(adjustment);
                    adjustmentTotal += quoted
                        ? this.scaleAmount(adjustment.amount, quantity, basis)
                        : adjustment.amount / basis;
                }
            }
        }
        // Rescaled promotions are rounded to whole units, so they can exceed the scaled quote.
        const total = quoted ? Math.max(0, amount + adjustmentTotal) : amount + adjustmentTotal;
        const roundingQuantity = quoted ? 1 : quantity;
        const listPriceBasis = !!this.listPriceIncludesTax;
        const taxShare = withTax === listPriceBasis ? undefined : this.getTaxShare();
        if (taxShare == null) {
            return roundMoney(this.withTaxBasis(total, withTax), roundingQuantity);
        }
        // With absolute tax amounts, the tax is that amount's share of this exact total, rounded
        // once. On the prorated line total it is exactly the stored amount.
        return applyTaxShare(roundMoney(total, roundingQuantity), taxShare, withTax);
    }

    private getTaxShare(): number | undefined {
        return getTaxShare(this.taxLines);
    }

    private getQuote(): { price: number; quantity: number } | undefined {
        const { quotedLinePrice, quotedQuantity } = this;
        return quotedLinePrice != null && quotedQuantity != null && quotedQuantity > 0
            ? { price: quotedLinePrice, quantity: quotedQuantity }
            : undefined;
    }

    private scaleAmount(amount: number, quantity: number, basis: number): number {
        return quantity === basis ? amount : (amount * quantity) / basis;
    }

    private withTaxBasis(amount: number, withTax: boolean): number {
        if (!!this.listPriceIncludesTax === withTax) {
            return amount;
        }
        const taxShare = this.getTaxShare();
        if (taxShare != null) {
            return withTax ? amount * (1 + taxShare) : amount * (1 - taxShare);
        }
        return withTax ? grossPriceOf(amount, this.taxRate) : netPriceOf(amount, this.taxRate);
    }

    /**
     * @description
     * The quantity that `adjustment.amount` (a line total) should be divided by to get a correct
     * per-unit share. `PROMOTION` adjustments are recomputed against the current `this.quantity`
     * on every recalculation, so that is their basis. The exception is a modification which
     * freezes the Promotions (see `PromotionFreezeStrategy`): the line keeps its amount, so units
     * added by the modification share the discount of the units that were paid for, and the line
     * is discounted by the same total as before. Other types (`DISTRIBUTED_ORDER_PROMOTION`, `OTHER`)
     * are a per-line share of an order-level amount that is redistributed by weight on every
     * recalculation, so their basis is pinned to `orderPlacedQuantity` - otherwise a partially
     * cancelled/refunded line's surviving units could absorb a bigger share than they're due. See
     * #5127 for the full reasoning.
     */
    private quantityBasisFor(adjustment: Adjustment): number {
        const basis = (() => {
            switch (adjustment.type) {
                case AdjustmentType.PROMOTION:
                    return this.quantity;
                case AdjustmentType.DISTRIBUTED_ORDER_PROMOTION:
                case AdjustmentType.OTHER:
                default:
                    return Math.max(this.orderPlacedQuantity, this.quantity);
            }
        })();
        // An empty line has no units to divide across; every caller discards the result in that
        // case, and 1 keeps a future caller that forgets from producing NaN (cf. #5101).
        return basis === 0 ? 1 : basis;
    }
}

export class V3ShippingLine {
    [key: string]: any;

    constructor(input: object) {
        Object.assign(this, input);
    }

    get price(): number {
        return this.listPriceIncludesTax ? this.fromListPriceBasis(this.listPrice, false) : this.listPrice;
    }

    get priceWithTax(): number {
        return roundMoney(
            this.listPriceIncludesTax ? this.listPrice : this.fromListPriceBasis(this.listPrice, true),
        );
    }

    get discountedPrice(): number {
        const result = this.listPrice + this.getAdjustmentsTotal();
        return roundMoney(this.listPriceIncludesTax ? this.fromListPriceBasis(result, false) : result);
    }

    get discountedPriceWithTax(): number {
        const result = this.listPrice + this.getAdjustmentsTotal();
        return roundMoney(this.listPriceIncludesTax ? result : this.fromListPriceBasis(result, true));
    }

    get taxRate(): number {
        return summate(this.taxLines, 'taxRate');
    }

    get discounts(): Discount[] {
        return (
            this.adjustments?.map(adjustment => {
                const amount = roundMoney(
                    this.listPriceIncludesTax
                        ? this.fromListPriceBasis(adjustment.amount, false)
                        : adjustment.amount,
                );
                const amountWithTax = roundMoney(
                    this.listPriceIncludesTax
                        ? adjustment.amount
                        : this.fromListPriceBasis(adjustment.amount, true),
                );
                return {
                    ...(adjustment as Omit<Adjustment, '__typename'>),
                    amount,
                    amountWithTax,
                };
            }) ?? []
        );
    }

    addAdjustment(adjustment: Adjustment) {
        this.adjustments = this.adjustments.concat(adjustment);
    }

    clearAdjustments() {
        this.adjustments = [];
    }

    /**
     * @description
     * The discounted price in the tax basis of `listPrice`. This is the value that the `amount` of
     * a {@link TaxLine} is a share of.
     *
     * @internal
     */
    getTaxableTotal(): number {
        return roundMoney(this.listPrice + this.getAdjustmentsTotal());
    }

    /**
     * @description
     * The total of all price adjustments. Will typically be a negative number due to discounts.
     */
    private getAdjustmentsTotal(): number {
        return summate(this.adjustments, 'amount');
    }

    private fromListPriceBasis(value: number, withTax: boolean): number {
        return convertTaxBasis(value, withTax, this.taxLines, this.taxRate);
    }
}

export class V3Surcharge {
    [key: string]: any;

    constructor(input: object) {
        Object.assign(this, input);
    }

    get price(): number {
        return roundMoney(
            this.listPriceIncludesTax ? this.fromListPriceBasis(this.listPrice, false) : this.listPrice,
        );
    }

    get priceWithTax(): number {
        return roundMoney(
            this.listPriceIncludesTax ? this.listPrice : this.fromListPriceBasis(this.listPrice, true),
        );
    }

    /**
     * @description
     * The price in the tax basis of `listPrice`. This is the value that the `amount` of a
     * {@link TaxLine} is a share of.
     *
     * @internal
     */
    getTaxableTotal(): number {
        return roundMoney(this.listPrice);
    }

    private fromListPriceBasis(value: number, withTax: boolean): number {
        return convertTaxBasis(value, withTax, this.taxLines, this.taxRate);
    }

    get taxRate(): number {
        return summate(this.taxLines, 'taxRate');
    }
}

/**
 * The v3 `DefaultOrderTaxCalculationStrategy.calculateOrderTotals()`, over the getters of the parts.
 */
export function v3CalculateOrderTotals(order: {
    lines?: V3OrderLine[];
    shippingLines?: V3ShippingLine[];
    surcharges?: V3Surcharge[];
}) {
    let subTotal = 0;
    let subTotalWithTax = 0;
    for (const line of order.lines ?? []) {
        subTotal += line.proratedLinePrice;
        subTotalWithTax += line.proratedLinePriceWithTax;
    }
    for (const surcharge of order.surcharges ?? []) {
        subTotal += surcharge.price;
        subTotalWithTax += surcharge.priceWithTax;
    }

    let shipping = 0;
    let shippingWithTax = 0;
    for (const shippingLine of order.shippingLines ?? []) {
        shipping += shippingLine.discountedPrice;
        shippingWithTax += shippingLine.discountedPriceWithTax;
    }

    return { subTotal, subTotalWithTax, shipping, shippingWithTax };
}
