import { Adjustment, AdjustmentType, Discount, TaxLine } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { summate } from '@vendure/common/lib/shared-utils';
import { Column, Entity, Index, ManyToOne, OneToMany } from 'typeorm';

import { Calculated } from '../../common/calculated-decorator';
import { roundMoney } from '../../common/round-money';
import {
    applyTaxShare,
    getTaxShare,
    grossPriceOf,
    hasTaxAmounts,
    netPriceOf,
    StoredTaxLine,
    sumTaxAmounts,
} from '../../common/tax-utils';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { Asset } from '../asset/asset.entity';
import { VendureEntity } from '../base/base.entity';
import { Channel } from '../channel/channel.entity';
import { CustomOrderLineFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { Money } from '../money.decorator';
import type { CancellationLine } from '../order-line-reference/cancellation-line.entity';
import { OrderLineReference } from '../order-line-reference/order-line-reference.entity';
import { Order } from '../order/order.entity';
import { ProductVariant } from '../product-variant/product-variant.entity';
import { ShippingLine } from '../shipping-line/shipping-line.entity';
import { Allocation } from '../stock-movement/allocation.entity';
import { Cancellation } from '../stock-movement/cancellation.entity';
import { Sale } from '../stock-movement/sale.entity';
import { TaxCategory } from '../tax-category/tax-category.entity';

/**
 * @description
 * A single line on an {@link Order} which contains information about the {@link ProductVariant} and
 * quantity ordered, as well as the price and tax information.
 *
 * @docsCategory entities
 */
@Entity()
export class OrderLine extends VendureEntity implements HasCustomFields {
    constructor(input?: DeepPartial<OrderLine>) {
        super(input);
    }

    /**
     * @description
     * The {@link Channel} of the {@link Seller} for a multivendor setup.
     */
    @Index()
    @ManyToOne(type => Channel, { nullable: true, onDelete: 'SET NULL' })
    sellerChannel?: Channel;

    @EntityId({ nullable: true })
    sellerChannelId?: ID;

    /**
     * @description
     * The {@link ShippingLine} to which this line has been assigned.
     * This is determined by the configured {@link ShippingLineAssignmentStrategy}.
     */
    @Index()
    @ManyToOne(type => ShippingLine, shippingLine => shippingLine.orderLines, {
        nullable: true,
        onDelete: 'SET NULL',
    })
    shippingLine?: ShippingLine;

    @EntityId({ nullable: true })
    shippingLineId?: ID;

    /**
     * @description
     * The {@link ProductVariant} which is being ordered.
     */
    @Index()
    @ManyToOne(type => ProductVariant, productVariant => productVariant.lines, { onDelete: 'CASCADE' })
    productVariant: ProductVariant;

    @EntityId()
    productVariantId: ID;

    @Index()
    @ManyToOne(type => TaxCategory)
    taxCategory: TaxCategory;

    @EntityId({ nullable: true })
    taxCategoryId: ID;

    @Index()
    @ManyToOne(type => Asset, asset => asset.featuredInVariants, { onDelete: 'SET NULL' })
    featuredAsset: Asset;

    @Index()
    @ManyToOne(type => Order, order => order.lines, { onDelete: 'CASCADE' })
    order: Order;

    @OneToMany(type => OrderLineReference, lineRef => lineRef.orderLine)
    linesReferences: OrderLineReference[];

    @OneToMany(type => Sale, sale => sale.orderLine)
    sales: Sale[];

    @Column()
    quantity: number;

    /**
     * @description
     * The quantity of this OrderLine at the time the order was placed (as per the {@link OrderPlacedStrategy}).
     */
    @Column({ default: 0 })
    orderPlacedQuantity: number;

    /**
     * @description
     * The price as calculated when the OrderLine was first added to the Order. Usually will be identical to the
     * `listPrice`, except when the ProductVariant price has changed in the meantime and a re-calculation of
     * the Order has been performed.
     */
    @Money({ nullable: true })
    initialListPrice: number;

    /**
     * @description
     * This is the price as listed by the ProductVariant (and possibly modified by the {@link OrderItemPriceCalculationStrategy}),
     * which, depending on the current Channel, may or may not include tax.
     */
    @Money()
    listPrice: number;

    /**
     * @description
     * The line total returned by `OrderItemPriceCalculationStrategy.calculateLinePrices`, in the
     * same tax basis as `listPrice`. When set, the line prices derive from this total rather than
     * from `listPrice`, which then holds the rounded unit price for display only.
     *
     * @internal
     */
    @Money({ nullable: true })
    quotedLinePrice?: number | null;

    /**
     * @description
     * The quantity that `quotedLinePrice` covers. It is kept when units are cancelled, so the
     * quote can be scaled to the remaining quantity without requesting a new one.
     *
     * @internal
     */
    @Column({ type: 'int', nullable: true })
    quotedQuantity?: number | null;

    /**
     * @description
     * The value recorded for each cancellation of units from this line.
     *
     * @internal
     */
    @OneToMany('CancellationLine', 'orderLine', { persistence: false })
    cancellationLines: CancellationLine[];

    /**
     * @description
     * Whether the listPrice includes tax, which depends on the settings of the current Channel.
     */
    @Column()
    listPriceIncludesTax: boolean;

    @Column('simple-json')
    adjustments: Adjustment[];

    @Column('simple-json')
    taxLines: TaxLine[];

    @OneToMany(type => Cancellation, cancellation => cancellation.orderLine)
    cancellations: Cancellation[];

    @OneToMany(type => Allocation, allocation => allocation.orderLine)
    allocations: Allocation[];

    @Column(type => CustomOrderLineFields)
    customFields: CustomOrderLineFields;

    /**
     * @description
     * The price of a single unit, excluding tax and discounts.
     */
    @Calculated()
    get unitPrice(): number {
        return this.getPrice(false, 1);
    }

    /**
     * @description
     * The price of a single unit, including tax but excluding discounts.
     */
    @Calculated()
    get unitPriceWithTax(): number {
        return this.getPrice(true, 1);
    }

    /**
     * @description
     * Non-zero if the `unitPrice` has changed since it was initially added to Order.
     */
    @Calculated()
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
    @Calculated()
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
    @Calculated()
    get discountedUnitPrice(): number {
        return this.getPrice(false, 1, AdjustmentType.PROMOTION);
    }

    /**
     * @description
     * The price of a single unit including discounts and tax
     */
    @Calculated()
    get discountedUnitPriceWithTax(): number {
        return this.getPrice(true, 1, AdjustmentType.PROMOTION);
    }

    /**
     * @description
     * The actual unit price, taking into account both item discounts _and_ prorated (proportionally-distributed)
     * Order-level discounts. This value is the true economic value of a single unit in this OrderLine, and is used in tax
     * and refund calculations.
     */
    @Calculated()
    get proratedUnitPrice(): number {
        return this.getPrice(false, 1, 'all');
    }

    /**
     * @description
     * The `proratedUnitPrice` including tax.
     */
    @Calculated()
    get proratedUnitPriceWithTax(): number {
        return this.getPrice(true, 1, 'all');
    }

    @Calculated()
    get unitTax(): number {
        return this.unitPriceWithTax - this.unitPrice;
    }

    @Calculated()
    get proratedUnitTax(): number {
        return this.proratedUnitPriceWithTax - this.proratedUnitPrice;
    }

    @Calculated()
    get taxRate(): number {
        return summate(this.taxLines, 'taxRate');
    }

    /**
     * @description
     * The total price of the line excluding tax and discounts.
     */
    @Calculated()
    get linePrice(): number {
        return this.getPrice(false, this.quantity);
    }

    /**
     * @description
     * The total price of the line including tax but excluding discounts.
     */
    @Calculated()
    get linePriceWithTax(): number {
        return this.getPrice(true, this.quantity);
    }

    /**
     * @description
     * The price of the line including discounts, excluding tax.
     */
    @Calculated()
    get discountedLinePrice(): number {
        return this.getPrice(false, this.quantity, AdjustmentType.PROMOTION);
    }

    /**
     * @description
     * The price of the line including discounts and tax.
     */
    @Calculated()
    get discountedLinePriceWithTax(): number {
        return this.getPrice(true, this.quantity, AdjustmentType.PROMOTION);
    }

    @Calculated()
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
    @Calculated()
    get lineTax(): number {
        return this.linePriceWithTax - this.linePrice;
    }

    /**
     * @description
     * The actual line price, taking into account both item discounts _and_ prorated (proportionally-distributed)
     * Order-level discounts. This value is the true economic value of the OrderLine, and is used in tax
     * and refund calculations.
     */
    @Calculated()
    get proratedLinePrice(): number {
        return this.getPrice(false, this.quantity, 'all');
    }

    /**
     * @description
     * The `proratedLinePrice` including tax.
     */
    @Calculated()
    get proratedLinePriceWithTax(): number {
        return this.getPrice(true, this.quantity, 'all');
    }

    /**
     * @description
     * The tax-inclusive refund for `quantity` units, after skipping the `alreadyRefunded` units refunded
     * before. Cancelled units come first, oldest cancellation first, then the units still on the line.
     * Cancelled units use their recorded value if their row has `pricedExactly` or this line has a quote
     * from `calculateLinePrices` or absolute tax amounts. In that second case the units still on the line
     * use their share of `proratedLinePriceWithTax`. All other units use `proratedUnitPriceWithTax`.
     * Requires the `cancellationLines` relation.
     *
     * @internal
     */
    getRefundAmountForUnits(quantity: number, alreadyRefunded: number): number {
        const parts = this.getRefundParts();
        if (!parts.length) {
            return this.proratedUnitPriceWithTax * quantity;
        }
        let amount = 0;
        for (const part of parts) {
            const skip = Math.min(part.quantity, alreadyRefunded);
            alreadyRefunded -= skip;
            const remaining = part.quantity - skip;
            const take = Math.min(remaining, quantity);
            if (take > 0) {
                amount += part.priceWithTaxOf(remaining) - part.priceWithTaxOf(remaining - take);
                quantity -= take;
                if (quantity === 0) break;
            }
        }
        return amount;
    }

    /** @internal */
    refundDependsOnEarlierRefunds(): boolean {
        return this.getRefundParts().length > 0;
    }

    /**
     * @description
     * Lowers the quantity by `quantity`, rescaling adjustments and tax amounts, and returns what the removed
     * units were worth.
     *
     * @internal
     */
    removeCancelledUnits(quantity: number): { price: number; priceWithTax: number; pricedExactly: boolean } {
        const priceBefore = this.proratedLinePrice;
        const priceWithTaxBefore = this.proratedLinePriceWithTax;
        const pricedExactly = this.isPricedExactly();
        this.setQuantityRescalingAdjustments(this.quantity - quantity);
        return {
            price: priceBefore - this.proratedLinePrice,
            priceWithTax: priceWithTaxBefore - this.proratedLinePriceWithTax,
            pricedExactly,
        };
    }

    private getRefundParts(): Array<{ quantity: number; priceWithTaxOf(units: number): number }> {
        const cancellationLines = this.cancellationLines ?? [];
        const pricedExactly = this.isPricedExactly();
        if (!pricedExactly && !cancellationLines.some(cancellationLine => cancellationLine.pricedExactly)) {
            return [];
        }
        const atUnitPrice = (units: number) => this.proratedUnitPriceWithTax * units;
        const parts = cancellationLines
            .slice()
            .sort(
                (a, b) =>
                    a.createdAt.getTime() - b.createdAt.getTime() || String(a.id).localeCompare(String(b.id)),
            )
            .map(cancellationLine => ({
                quantity: cancellationLine.quantity,
                priceWithTaxOf:
                    cancellationLine.pricedExactly || pricedExactly
                        ? atRecordedPrice(cancellationLine)
                        : atUnitPrice,
            }));
        if (this.quantity > 0) {
            parts.push({
                quantity: this.quantity,
                priceWithTaxOf: pricedExactly
                    ? (units: number) => this.proratedLinePriceWithTaxAt(units)
                    : atUnitPrice,
            });
        }
        return parts;
    }

    private isPricedExactly(): boolean {
        return this.isQuoted() || hasTaxAmounts(this.taxLines);
    }

    private proratedLinePriceWithTaxAt(quantity: number): number {
        if (quantity === this.quantity) {
            return this.proratedLinePriceWithTax;
        }
        const copy = new OrderLine(this);
        copy.setQuantityRescalingAdjustments(quantity);
        return copy.proratedLinePriceWithTax;
    }

    @Calculated()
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
     * per-unit share. `PROMOTION` adjustments are always freshly recomputed against the current
     * `this.quantity`, so that is their basis. Other types (`DISTRIBUTED_ORDER_PROMOTION`, `OTHER`)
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

function atRecordedPrice(cancellationLine: CancellationLine): (units: number) => number {
    // Bigint money columns support totals up to Number.MAX_SAFE_INTEGER.
    const divisor = BigInt(cancellationLine.quantity);
    return units =>
        Number((BigInt(cancellationLine.priceWithTax) * BigInt(units) + divisor / BigInt(2)) / divisor);
}
