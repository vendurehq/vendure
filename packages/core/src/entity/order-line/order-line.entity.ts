import { Adjustment, AdjustmentType, Discount, TaxLine } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { summate } from '@vendure/common/lib/shared-utils';
import { Column, Entity, Index, ManyToOne, OneToMany } from 'typeorm';
import type { CancellationLine } from '../order-line-reference/cancellation-line.entity';

import { Calculated } from '../../common/calculated-decorator';
import { PricedCharge } from '../../common/order-pricing/order-price-snapshot-types';
import {
    isQuotedLine,
    orderLinePrice,
    orderLineTaxableTotal,
    orderLineUnitPriceForPromotion,
} from '../../common/order-pricing/price-arithmetic';
import { roundMoney } from '../../common/round-money';
import { grossPriceOf, netPriceOf } from '../../common/tax-utils';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { Asset } from '../asset/asset.entity';
import { VendureEntity } from '../base/base.entity';
import { Channel } from '../channel/channel.entity';
import { CustomOrderLineFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { Money } from '../money.decorator';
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

    /**
     * @description
     * Money off the line, as line totals. In a stored line, `amount` is net and `amountWithTax`
     * gross, both zero or negative (RFC OSS-1571, 6.1). In a pricing working copy, while the
     * promotions step runs, `amount` is in the basis of `listPrice`, as v3 promotion actions
     * return it.
     */
    @Column('simple-json')
    adjustments: Adjustment[];

    /**
     * @description
     * The tax of the line's prorated value. The amounts add up to
     * `proratedLinePriceWithTax - proratedLinePrice`.
     */
    @Column('simple-json')
    taxLines: TaxLine[];

    /**
     * @description
     * Positive amounts on the line that aren't part of its price, such as a deposit.
     */
    @Column('simple-json', { nullable: true })
    charges: PricedCharge[] | null;

    @OneToMany(type => Cancellation, cancellation => cancellation.orderLine)
    cancellations: Cancellation[];

    @OneToMany(type => Allocation, allocation => allocation.orderLine)
    allocations: Allocation[];

    @Column(type => CustomOrderLineFields)
    customFields: CustomOrderLineFields;

    // ---------------------------------------------------------------------------------------
    // The stored prices (RFC OSS-1571, 6.1). The OrderPricingStrategy sets them. Nothing is
    // derived on read. The unit prices are for display only.
    // ---------------------------------------------------------------------------------------

    /**
     * @description
     * The price of a single unit, excluding tax and discounts.
     */
    @Money({ nullable: true })
    unitPrice: number;

    /**
     * @description
     * The price of a single unit, including tax but excluding discounts.
     */
    @Money({ nullable: true })
    unitPriceWithTax: number;

    /**
     * @description
     * Non-zero if the `unitPrice` has changed since it was initially added to Order.
     */
    @Money({ nullable: true })
    unitPriceChangeSinceAdded: number;

    /**
     * @description
     * Non-zero if the `unitPriceWithTax` has changed since it was initially added to Order.
     */
    @Money({ nullable: true })
    unitPriceWithTaxChangeSinceAdded: number;

    /**
     * @description
     * The price of a single unit including discounts, excluding tax.
     */
    @Money({ nullable: true })
    discountedUnitPrice: number;

    @Money({ nullable: true })
    discountedUnitPriceWithTax: number;

    /**
     * @description
     * The unit price, taking into account both item discounts and prorated Order-level discounts.
     */
    @Money({ nullable: true })
    proratedUnitPrice: number;

    @Money({ nullable: true })
    proratedUnitPriceWithTax: number;

    /**
     * @description
     * The total price of the line excluding tax and discounts.
     */
    @Money({ nullable: true })
    linePrice: number;

    @Money({ nullable: true })
    linePriceWithTax: number;

    /**
     * @description
     * The price of the line after item discounts. `linePrice` plus the `PROMOTION` adjustments.
     */
    @Money({ nullable: true })
    discountedLinePrice: number;

    @Money({ nullable: true })
    discountedLinePriceWithTax: number;

    /**
     * @description
     * The line's value after its share of Order-level discounts and its charges. This is the value
     * that tax and refunds are based on.
     */
    @Money({ nullable: true })
    proratedLinePrice: number;

    @Money({ nullable: true })
    proratedLinePriceWithTax: number;

    // Sums and differences of stored values, which RFC 6.1 allows on read.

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
     * The adjustments grouped by source. Only adds up stored amounts.
     */
    @Calculated()
    get discounts(): Discount[] {
        return groupDiscounts(this.adjustments);
    }

    /**
     * @description
     * The refund parts of the line: the value of each cancellation, then the remaining units. Since v4
     * every line is refunded from its stored values, so all units together refund what was paid.
     * Requires the `cancellationLines` relation.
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

    // Pricing working copy only: the methods below read the pricing inputs (`listPrice`, the
    // adjustments in the list price basis and the rates), as the v3 promotion and tax code expects.

    /**
     * @description
     * Converts a promotion amount from the channel's price basis to the line's.
     */
    getAdjustmentAmount(amount: number, includesTax: boolean): number {
        if (!this.isQuoted()) {
            return amount;
        }
        if (includesTax === this.listPriceIncludesTax) {
            return roundMoney(amount);
        }
        return roundMoney(
            includesTax ? netPriceOf(amount, this.taxRate) : grossPriceOf(amount, this.taxRate),
        );
    }

    /**
     * @description
     * The prorated line total in the tax basis of `listPrice`.
     */
    getTaxableLineTotal(): number {
        return orderLineTaxableTotal(this);
    }

    addAdjustment(adjustment: Adjustment) {
        // We should not allow adding adjustments which would
        // result in a negative unit price
        const maxDiscount = orderLinePrice(this, !!this.listPriceIncludesTax, this.quantity, 'all') * -1;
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
     * Sets the quantity, and scales the item promotions to it. Works on stored adjustments (net
     * and gross) and on working copy adjustments.
     */
    setQuantityRescalingAdjustments(newQuantity: number) {
        if (0 < newQuantity) {
            const scaleFactor = newQuantity / this.quantity;
            this.adjustments = (this.adjustments ?? []).map(adjustment =>
                adjustment.type === AdjustmentType.PROMOTION
                    ? {
                          ...adjustment,
                          amount: roundMoney(adjustment.amount * scaleFactor),
                          ...((adjustment as any).amountWithTax != null
                              ? { amountWithTax: roundMoney((adjustment as any).amountWithTax * scaleFactor) }
                              : {}),
                      }
                    : adjustment,
            );
        }
        this.quantity = newQuantity;
    }

    clearAdjustments(type?: AdjustmentType) {
        if (!type) {
            this.adjustments = [];
        } else {
            this.adjustments = this.adjustments ? this.adjustments.filter(a => a.type !== type) : [];
        }
    }

    isQuoted(): boolean {
        return isQuotedLine(this);
    }

    /**
     * @description
     * The unit price a percentage promotion works from. For a quoted line it is unrounded.
     */
    getUnitPriceForPromotion(withTax: boolean): number {
        return orderLineUnitPriceForPromotion(this, withTax);
    }
}

/**
 * Groups stored adjustments by source, adding their amounts.
 */
export function groupDiscounts(adjustments: Adjustment[] | undefined): Discount[] {
    const grouped = new Map<string, Discount>();
    for (const adjustment of adjustments ?? []) {
        const amountWithTax = (adjustment as any).amountWithTax ?? adjustment.amount;
        const group = grouped.get(adjustment.adjustmentSource);
        if (group) {
            group.amount += adjustment.amount;
            group.amountWithTax += amountWithTax;
        } else {
            const { data, ...rest } = adjustment as any;
            grouped.set(adjustment.adjustmentSource, { ...rest, amount: adjustment.amount, amountWithTax });
        }
    }
    return [...grouped.values()];
}
