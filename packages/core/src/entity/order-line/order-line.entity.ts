import { Adjustment, AdjustmentType, Discount, TaxLine } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { summate } from '@vendure/common/lib/shared-utils';
import { BeforeInsert, Column, Entity, Index, ManyToOne, OneToMany } from 'typeorm';

import { Calculated } from '../../common/calculated-decorator';
import type { NotPurchasableReason } from '../../common/error/errors';
import { PricedAdjustment, PricedCharge } from '../../common/order-pricing/order-price-snapshot-types';
import {
    isQuotedLine,
    orderLineTaxableTotal,
    orderLineUnitPriceForPromotion,
} from '../../common/order-pricing/price-arithmetic';
import { roundMoney } from '../../common/round-money';
import { grossPriceOf, netPriceOf } from '../../common/tax-utils';
import { AppliedPriceList } from '../../common/types/common-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { Asset } from '../asset/asset.entity';
import { VendureEntity } from '../base/base.entity';
import { CustomOrderLineFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { Money } from '../money.decorator';
import { OrderLineGroup } from '../order-line-group/order-line-group.entity';
import type { CancellationLine } from '../order-line-reference/cancellation-line.entity';
import { OrderLineReference } from '../order-line-reference/order-line-reference.entity';
import { Order } from '../order/order.entity';
import { ProductVariant } from '../product-variant/product-variant.entity';
import { Seller } from '../seller/seller.entity';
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
@Index(['order', 'pricingKey'], { unique: true })
export class OrderLine extends VendureEntity implements HasCustomFields {
    constructor(input?: DeepPartial<OrderLine>) {
        super(input);
    }

    /**
     * @description
     * The {@link Seller} whose offer the line is, or `null` for the shop's own offer. It is set when
     * the line is added, from the `sellerId` of the input, which needs the Seller's approved
     * {@link Listing} of the variant in the Store. It is part of what makes a line: the same variant
     * from two Sellers is two lines. The {@link OrderSellerStrategy} splits the Order by it.
     *
     * @since 4.0.0
     */
    @Index()
    @ManyToOne(type => Seller, { nullable: true, onDelete: 'SET NULL' })
    seller?: Seller | null;

    @EntityId({ nullable: true })
    sellerId?: ID | null;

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
    shippingLineId?: ID | null;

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

    /**
     * @description
     * The kit which the line is a component of, or `null` for a line which is not part of a kit.
     * See {@link VariantComponentStrategy}.
     *
     * @since 4.0.0
     */
    @Index()
    @ManyToOne(type => OrderLineGroup, group => group.lines, { nullable: true, onDelete: 'CASCADE' })
    group?: OrderLineGroup | null;

    @EntityId({ nullable: true })
    groupId?: ID | null;

    /**
     * @description
     * For a line of an {@link OrderLineGroup}: the units of the component which one unit of the kit
     * contains. Fixed when the group is created. `null` for a line which is not part of a kit.
     *
     * @since 4.0.0
     */
    @Column({ type: 'int', nullable: true })
    groupQuantity?: number | null;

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
     * The line total that `OrderItemPriceCalculationStrategy.calculateLinePrices` returned in this
     * request, in the same tax basis as `listPrice`, for `quotedQuantity` units. While the line has
     * that quantity, its prices derive from this total rather than from `listPrice`, which then holds
     * the rounded unit price. It isn't stored: a line read from the database is priced from its
     * stored line price.
     *
     * @internal
     */
    quotedLinePrice?: number | null;

    /**
     * @description
     * The quantity that `quotedLinePrice` covers.
     *
     * @internal
     */
    quotedQuantity?: number | null;

    /**
     * @description
     * The {@link PriceList} that `listPrice` comes from, as the `metadata.appliedPriceList` of the
     * price calculation that set it. A quote from `calculateLinePrices` records the
     * `metadata.appliedPriceList` of the quote. `null` when the price comes from no list, for
     * example a price that an outer layer replaced without naming a list, or a line priced before
     * v4.0. It names the list by its ID and code with no foreign key, so it stays after the list is
     * deleted.
     *
     * @since 4.0.0
     */
    @Column('simple-json', { nullable: true })
    appliedPriceList: AppliedPriceList | null;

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
     * Positive amounts on the line that are not part of its price, such as a deposit. They are
     * included in `proratedLinePrice`.
     *
     * @since 4.0.0
     */
    @Column('simple-json')
    charges: PricedCharge[];

    /**
     * @description
     * Identifies a line that the {@link OrderPricingStrategy} owns, such as a free gift. It is
     * unique within the Order. `null` for a line that the customer added.
     *
     * @since 4.0.0
     */
    @Column({ type: 'varchar', nullable: true })
    pricingKey: string | null;

    /**
     * @description
     * Why the line can't be bought, as found by the last check of the line, or `null` when it can.
     * It is not a live value: see `OrderService.checkOrderLines()` for when the lines are checked.
     *
     * @since 4.0.0
     */
    @Column({ type: 'varchar', nullable: true })
    notPurchasableReason: NotPurchasableReason | null;

    /**
     * @description
     * Whether the customer may remove the line in the Shop API. Always `true` for a line that the
     * customer added. For a line with a `pricingKey`, the {@link OrderPricingStrategy} sets it.
     *
     * @since 4.0.0
     */
    @Column({ default: true })
    customerCanRemove: boolean;

    /**
     * @description
     * Whether the customer may change the quantity of the line in the Shop API. Always `true` for a
     * line that the customer added. For a line with a `pricingKey`, the {@link OrderPricingStrategy}
     * sets it.
     *
     * @since 4.0.0
     */
    @Column({ default: true })
    customerCanChangeQuantity: boolean;

    // The stored prices. The OrderPricingStrategy sets them and nothing derives them on read.

    /**
     * @description
     * The price of a single unit, excluding tax and discounts.
     */
    @Money({ default: 0 })
    unitPrice: number;

    /**
     * @description
     * The price of a single unit, including tax but excluding discounts.
     */
    @Money({ default: 0 })
    unitPriceWithTax: number;

    /**
     * @description
     * Non-zero if the `unitPrice` has changed since it was initially added to Order.
     */
    @Money({ default: 0 })
    unitPriceChangeSinceAdded: number;

    /**
     * @description
     * Non-zero if the `unitPriceWithTax` has changed since it was initially added to Order.
     */
    @Money({ default: 0 })
    unitPriceWithTaxChangeSinceAdded: number;

    /**
     * @description
     * The price of a single unit including discounts, excluding tax.
     *
     * If Order-level discounts have been applied, this will not be the
     * actual taxable unit price (see `proratedUnitPrice`), but is generally the
     * correct price to display to customers to avoid confusion
     * about the internal handling of distributed Order-level discounts.
     */
    @Money({ default: 0 })
    discountedUnitPrice: number;

    /**
     * @description
     * The price of a single unit including discounts and tax.
     */
    @Money({ default: 0 })
    discountedUnitPriceWithTax: number;

    /**
     * @description
     * The actual unit price, taking into account both item discounts _and_ prorated (proportionally-distributed)
     * Order-level discounts. This value is the true economic value of a single unit in this OrderLine, and is used in tax
     * and refund calculations.
     */
    @Money({ default: 0 })
    proratedUnitPrice: number;

    /**
     * @description
     * The `proratedUnitPrice` including tax.
     */
    @Money({ default: 0 })
    proratedUnitPriceWithTax: number;

    /**
     * @description
     * The total price of the line excluding tax and discounts.
     */
    @Money({ default: 0 })
    linePrice: number;

    /**
     * @description
     * The total price of the line including tax but excluding discounts.
     */
    @Money({ default: 0 })
    linePriceWithTax: number;

    /**
     * @description
     * The price of the line including item discounts, excluding tax: `linePrice` plus the
     * `PROMOTION` adjustments.
     */
    @Money({ default: 0 })
    discountedLinePrice: number;

    /**
     * @description
     * The price of the line including item discounts and tax.
     */
    @Money({ default: 0 })
    discountedLinePriceWithTax: number;

    /**
     * @description
     * The actual line price, taking into account item discounts, the line's share of Order-level
     * discounts and its charges. This value is the true economic value of the OrderLine, and is
     * used in tax and refund calculations.
     */
    @Money({ default: 0 })
    proratedLinePrice: number;

    /**
     * @description
     * The `proratedLinePrice` including tax.
     */
    @Money({ default: 0 })
    proratedLinePriceWithTax: number;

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
        return summate(this.taxLines ?? [], 'taxRate');
    }

    /**
     * @description
     * The total tax on this line, before Order-level discounts.
     */
    @Calculated()
    get lineTax(): number {
        return this.linePriceWithTax - this.linePrice;
    }

    @Calculated()
    get proratedLineTax(): number {
        return this.proratedLinePriceWithTax - this.proratedLinePrice;
    }

    /**
     * @description
     * The adjustments of the line grouped by their source, adding up the stored amounts. Empty when
     * the quantity is 0: a fully cancelled line keeps its adjustments as a record, but has no units
     * left to discount.
     */
    @Calculated()
    get discounts(): Discount[] {
        return this.quantity === 0 ? [] : groupDiscounts(this.adjustments);
    }

    /**
     * @description
     * The tax-inclusive value of this line in refund order: each earlier cancellation at the value it
     * was recorded with, followed by the remaining units at their stored price. Refunds of these
     * parts add up to exactly what was paid. Requires the `cancellationLines` relation.
     *
     * @internal
     */
    getRefundPriceParts(): Array<{ priceWithTax: number; quantity: number }> {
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

    @BeforeInsert()
    protected setEmptyCharges() {
        this.charges = this.charges ?? [];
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
        // Promotions run while absolute tax amounts are detached (see DefaultOrderPricingStrategy),
        // so the conversion always uses the rate.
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
        return orderLineTaxableTotal(this);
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
     * Sets this line's quantity to `newQuantity`, rescaling its adjustments (the net `amount` and
     * the gross `amountWithTax`) to match: each stored adjustment is a total for the current
     * quantity. Used where an order modification lowers a line's quantity, before the Order is
     * priced again with its promotions frozen.
     *
     * A `newQuantity` of 0 sets the quantity but leaves the adjustments untouched, so that the
     * record of the discount that had applied is kept for plugins and accounting exports.
     */
    // OSS-1839: only the v3 price arithmetic specs call this. It goes with that code.
    setQuantityRescalingAdjustments(newQuantity: number) {
        if (0 < newQuantity && 0 < this.quantity) {
            const scaleFactor = newQuantity / this.quantity;
            this.adjustments = (this.adjustments ?? []).map((adjustment: StoredAdjustment) => ({
                ...adjustment,
                amount: roundMoney(adjustment.amount * scaleFactor),
                ...(adjustment.amountWithTax != null
                    ? { amountWithTax: roundMoney(adjustment.amountWithTax * scaleFactor) }
                    : {}),
            }));
        }
        this.quantity = newQuantity;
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
        return isQuotedLine(this);
    }

    /**
     * @description
     * The unit price that a promotion should discount, in the requested tax basis: the line price
     * divided by the quantity, before rounding. For a line priced by
     * `OrderItemPriceCalculationStrategy.calculateLinePrices` this is the quote divided by its
     * quantity. For other lines it is the `listPrice` converted to the requested tax basis. Since it
     * is not rounded, a percentage discount on the unit price matches the same discount on the line
     * total. It can differ by a fraction of a cent from `unitPrice` or `unitPriceWithTax`.
     *
     * @example
     * ```ts
     * const unitPrice = orderLine.getUnitPriceForPromotion(ctx.requireMarket().pricesIncludeTax);
     * return -unitPrice * (args.discount / 100);
     * ```
     *
     * @since 3.9.0
     */
    getUnitPriceForPromotion(withTax: boolean): number {
        return orderLineUnitPriceForPromotion(this, withTax);
    }
}

/**
 * @description
 * An adjustment as stored on an OrderLine or ShippingLine: `amount` is net and `amountWithTax`
 * gross. Rows written before 4.0 have no `amountWithTax`. In a pricing working copy
 * `amountWithTax` is absent and `amount` is in the basis of `listPrice`.
 *
 * @internal
 */
export type StoredAdjustment = Adjustment & Partial<Pick<PricedAdjustment, 'amountWithTax'>>;

/**
 * @description
 * Groups adjustments by their source, adding up their amounts. An adjustment without
 * `amountWithTax` counts its `amount` for both.
 *
 * @internal
 */
export function groupDiscounts(adjustments: StoredAdjustment[] | undefined): Discount[] {
    const grouped = new Map<string, Discount>();
    for (const adjustment of adjustments ?? []) {
        const amountWithTax = adjustment.amountWithTax ?? adjustment.amount;
        const group = grouped.get(adjustment.adjustmentSource);
        if (group) {
            group.amount += adjustment.amount;
            group.amountWithTax += amountWithTax;
        } else {
            grouped.set(adjustment.adjustmentSource, {
                adjustmentSource: adjustment.adjustmentSource,
                type: adjustment.type,
                description: adjustment.description,
                amount: adjustment.amount,
                amountWithTax,
                ...(adjustment.funder != null ? { funder: adjustment.funder } : {}),
            });
        }
    }
    return [...grouped.values()];
}
