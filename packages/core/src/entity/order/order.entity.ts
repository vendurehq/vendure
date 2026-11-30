import type { RequestContext } from '../../api/common/request-context';
import {
    CurrencyCode,
    Discount,
    OrderAddress,
    OrderTaxSummary,
    OrderType,
} from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { summate } from '@vendure/common/lib/shared-utils';
import { Column, Entity, Index, JoinTable, ManyToMany, ManyToOne, OneToMany } from 'typeorm';

import { Calculated } from '../../common/calculated-decorator';
import { InternalServerError } from '../../common/error/errors';
import {
    OrderPricingStatus,
    SnapshotTaxSummaryEntry,
} from '../../common/order-pricing/order-price-snapshot-types';
import { ChannelAware } from '../../common/types/common-types';
import { getConfig } from '../../config/config-helpers';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { OrderState } from '../../service/helpers/order-state-machine/order-state';
import { VendureEntity } from '../base/base.entity';
import { Channel } from '../channel/channel.entity';
import {
    ChannelCustomFieldsOptions,
    readChannelCustomFields,
} from '../channel-assignment/channel-custom-fields';
import { CustomOrderFields } from '../custom-entity-fields';
import { Customer } from '../customer/customer.entity';
import { EntityId } from '../entity-id.decorator';
import { Fulfillment } from '../fulfillment/fulfillment.entity';
import { Money } from '../money.decorator';
import { OrderLine } from '../order-line/order-line.entity';
import { OrderModification } from '../order-modification/order-modification.entity';
import { Payment } from '../payment/payment.entity';
import { Promotion } from '../promotion/promotion.entity';
import { ShippingLine } from '../shipping-line/shipping-line.entity';
import { Surcharge } from '../surcharge/surcharge.entity';
import { Zone } from '../zone/zone.entity';

/**
 * @description
 * An Order is created whenever a {@link Customer} adds an item to the cart. It contains all the
 * information required to fulfill an order: which {@link ProductVariant}s in what quantities;
 * the shipping address and price; any applicable promotions; payments etc.
 *
 * An Order exists in a well-defined state according to the {@link OrderState} type. A state machine
 * is used to govern the transition from one state to another.
 *
 * @docsCategory entities
 */
@Entity()
export class Order extends VendureEntity implements ChannelAware, HasCustomFields {
    constructor(input?: DeepPartial<Order>) {
        super(input);
    }

    @Column('varchar', { default: OrderType.Regular })
    type: OrderType;

    @OneToMany(type => Order, sellerOrder => sellerOrder.aggregateOrder)
    sellerOrders: Order[];

    @Index()
    @ManyToOne(type => Order, aggregateOrder => aggregateOrder.sellerOrders)
    aggregateOrder?: Order;

    @EntityId({ nullable: true })
    aggregateOrderId?: ID;

    /**
     * @description
     * A unique code for the Order, generated according to the
     * {@link OrderCodeStrategy}. This should be used as an order reference
     * for Customers, rather than the Order's id.
     */
    @Column()
    @Index({ unique: true })
    code: string;

    @Column('varchar') state: OrderState;

    /**
     * @description
     * Whether the Order is considered "active", meaning that the
     * Customer can still make changes to it and has not yet completed
     * the checkout process.
     * This is governed by the {@link OrderPlacedStrategy}.
     */
    @Column({ default: true })
    active: boolean;

    /**
     * @description
     * The date & time that the Order was placed, i.e. the Customer
     * completed the checkout and the Order is no longer "active".
     * This is governed by the {@link OrderPlacedStrategy}.
     */
    @Column({ nullable: true })
    @Index()
    orderPlacedAt?: Date;

    /**
     * @description
     * The date & time that the Order's prices, promotions and taxes were last recalculated via
     * {@link OrderService.applyPriceAdjustments}. Used by the configured {@link OrderRecalculationStrategy}
     * to determine whether an active Order is stale and should be recalculated on read.
     * Shipping method eligibility and rates are NOT included in read-time recalculation.
     *
     * @since 3.8.0
     */
    // `precision: 6` stores fractional seconds. Without it, MySQL's `DATETIME` has
    // second-level precision and *rounds* the stored value, which can push a freshly
    // stamped timestamp into the future relative to `Date.now()` — making the
    // OrderRecalculationStrategy staleness check (e.g. TTL 0) incorrectly report "not
    // stale" and skip the read-time recalculation.
    @Column({ nullable: true, precision: 6 })
    pricingUpdatedAt?: Date;

    @Index()
    @ManyToOne(type => Customer, customer => customer.orders)
    customer?: Customer;

    @EntityId({ nullable: true })
    customerId?: ID;

    @OneToMany(type => OrderLine, line => line.order)
    lines: OrderLine[];

    /**
     * @description
     * Surcharges are arbitrary modifications to the Order total which are neither
     * ProductVariants nor discounts resulting from applied Promotions. For example,
     * one-off discounts based on customer interaction, or surcharges based on payment
     * methods.
     *
     * Surcharges are attached and removed with {@link OrderService.addSurchargeToOrder} and
     * {@link OrderService.removeSurchargeFromOrder}. Saving an Order does not detach a
     * Surcharge which is missing from this array, and repricing the Order does not attach one
     * which was saved without its `order` property set.
     */
    @OneToMany(type => Surcharge, surcharge => surcharge.order)
    surcharges: Surcharge[];

    /**
     * @description
     * An array of all coupon codes applied to the Order.
     */
    @Column('simple-array')
    couponCodes: string[];

    /**
     * @description
     * Promotions applied to the order. Only gets populated after the payment process has completed,
     * i.e. the Order is no longer active.
     */
    @ManyToMany(type => Promotion, promotion => promotion.orders)
    @JoinTable()
    promotions: Promotion[];

    @Column('simple-json') shippingAddress: OrderAddress;

    @Column('simple-json') billingAddress: OrderAddress;

    @OneToMany(type => Payment, payment => payment.order)
    payments: Payment[];

    @ManyToMany(type => Fulfillment, fulfillment => fulfillment.orders)
    @JoinTable()
    fulfillments: Fulfillment[];

    @Column('varchar')
    currencyCode: CurrencyCode;

    @Column(type => CustomOrderFields)
    customFields: CustomOrderFields;

    /**
     * @description
     * Returns the values of the Order's channel-scoped custom fields in a Channel, or `undefined` if
     * it is not assigned to that Channel. An Order loaded with a RequestContext already has the
     * values of its Channel on `customFields`: see {@link ChannelAssignmentService.getChannelCustomFields}
     * for when to use this method, and its options.
     *
     * @since 4.0.0
     */
    getChannelCustomFields(
        ctx: RequestContext,
        options?: ChannelCustomFieldsOptions<CustomOrderFields>,
    ): Promise<Partial<CustomOrderFields> | undefined> {
        return readChannelCustomFields(ctx, Order, this, options);
    }

    /**
     * @description
     * The Zone used for the tax calculation the last time the Order was calculated. It is
     * set to `null` if that Zone is deleted, so the next calculation applies the active tax Zone.
     *
     * @since 4.0.0
     */
    @Index()
    @ManyToOne(type => Zone, { onDelete: 'SET NULL' })
    taxZone?: Zone | null;

    @EntityId({ nullable: true })
    taxZoneId?: ID;

    /**
     * @description
     * The country code used to look up country TaxRates the last time the Order was calculated:
     * the result of `TaxZoneStrategy.determineTaxCountryCode()`, which by default is the country of
     * the shipping address, or an empty string if there was none. When it changes, every OrderLine
     * is taxed again, as when the tax Zone changes. It is `null`
     * until the first calculation, so an Order placed before it existed keeps its taxes.
     *
     * @since 4.0.0
     */
    @Column({ type: 'varchar', nullable: true })
    taxCountryCode?: string | null;

    @ManyToMany(type => Channel)
    // The junction table is owned by the channel assignment entity, which manages its schema.
    @JoinTable({ synchronize: false })
    channels: Channel[];

    @OneToMany(type => OrderModification, modification => modification.order)
    modifications: OrderModification[];

    /**
     * @description
     * The subTotal is the total of all OrderLines in the Order. This figure also includes any Order-level
     * discounts which have been prorated (proportionally distributed) amongst the OrderItems.
     * To get a total of all OrderLines which does not account for prorated discounts, use the
     * sum of {@link OrderLine}'s `discountedLinePrice` values.
     */
    @Money()
    subTotal: number;

    /**
     * @description
     * Same as subTotal, but inclusive of tax.
     */
    @Money()
    subTotalWithTax: number;

    /**
     * @description
     * The shipping charges applied to this order.
     */
    @OneToMany(type => ShippingLine, shippingLine => shippingLine.order)
    shippingLines: ShippingLine[];

    /**
     * @description
     * The total of all the `shippingLines`.
     */
    @Money({ default: 0 })
    shipping: number;

    @Money({ default: 0 })
    shippingWithTax: number;

    // ---------------------------------------------------------------------------------------
    // v4 price snapshot (RFC OSS-1571, 6.1). Spike A shadow mode: written next to the v3
    // totals. `snapshotSubTotal` excludes surcharges, as in v4. The `snapshot*` properties are
    // renamed when the v3 columns and getters are removed.
    // ---------------------------------------------------------------------------------------

    @Money({ nullable: true })
    snapshotSubTotal: number | null;

    @Money({ nullable: true })
    snapshotSubTotalWithTax: number | null;

    @Money({ nullable: true })
    surchargeTotal: number | null;

    @Money({ nullable: true })
    surchargeTotalWithTax: number | null;

    @Money({ nullable: true })
    snapshotShipping: number | null;

    @Money({ nullable: true })
    snapshotShippingWithTax: number | null;

    @Money({ nullable: true })
    snapshotTotal: number | null;

    @Money({ nullable: true })
    snapshotTotalWithTax: number | null;

    @Column({ type: 'varchar', nullable: true })
    pricingStatus: OrderPricingStatus | null;

    /**
     * @description
     * Owned by the OrderPricingStrategy. Vendure stores it and never validates it.
     */
    @Column('simple-json', { nullable: true })
    pricingMeta: Record<string, any> | null;

    @Column('simple-json', { nullable: true })
    snapshotTaxSummary: SnapshotTaxSummaryEntry[] | null;

    @Calculated({ relations: ['lines', 'shippingLines'] })
    get discounts(): Discount[] {
        this.throwIfLinesNotJoined('discounts');
        const groupedAdjustments = new Map<string, Discount>();
        for (const line of this.lines ?? []) {
            for (const discount of line.discounts) {
                const adjustment = groupedAdjustments.get(discount.adjustmentSource);
                if (adjustment) {
                    adjustment.amount += discount.amount;
                    adjustment.amountWithTax += discount.amountWithTax;
                } else {
                    groupedAdjustments.set(discount.adjustmentSource, { ...discount });
                }
            }
        }
        for (const shippingLine of this.shippingLines ?? []) {
            for (const discount of shippingLine.discounts) {
                const adjustment = groupedAdjustments.get(discount.adjustmentSource);
                if (adjustment) {
                    adjustment.amount += discount.amount;
                    adjustment.amountWithTax += discount.amountWithTax;
                } else {
                    groupedAdjustments.set(discount.adjustmentSource, { ...discount });
                }
            }
        }
        return [...groupedAdjustments.values()];
    }

    /**
     * @description
     * Equal to `subTotal` plus `shipping`
     */
    @Calculated({
        query: qb =>
            qb
                .leftJoin(
                    qb1 => {
                        return qb1
                            .from(Order, 'order')
                            .select('order.shipping + order.subTotal', 'total')
                            .addSelect('order.id', 'oid');
                    },
                    't1',
                    't1.oid = order.id',
                )
                .addSelect('t1.total', 'total'),
        expression: 'total',
    })
    get total(): number {
        return this.subTotal + (this.shipping || 0);
    }

    /**
     * @description
     * The final payable amount. Equal to `subTotalWithTax` plus `shippingWithTax`.
     */
    @Calculated({
        query: qb =>
            qb
                .leftJoin(
                    qb1 => {
                        return qb1
                            .from(Order, 'order')
                            .select('order.shippingWithTax + order.subTotalWithTax', 'twt')
                            .addSelect('order.id', 'oid');
                    },
                    't1',
                    't1.oid = order.id',
                )
                .addSelect('t1.twt', 'twt'),
        expression: 'twt',
    })
    get totalWithTax(): number {
        return this.subTotalWithTax + (this.shippingWithTax || 0);
    }

    @Calculated({
        relations: ['lines'],
        query: qb => {
            qb.leftJoin(
                qb1 => {
                    return qb1
                        .from(Order, 'order')
                        .select('SUM(lines.quantity)', 'qty')
                        .addSelect('order.id', 'oid')
                        .leftJoin('order.lines', 'lines')
                        .groupBy('order.id');
                },
                't1',
                't1.oid = order.id',
            ).addSelect('t1.qty', 'qty');
        },
        expression: 'qty',
    })
    get totalQuantity(): number {
        this.throwIfLinesNotJoined('totalQuantity');
        return summate(this.lines, 'quantity');
    }

    /**
     * @description
     * A summary of the taxes being applied to this Order.
     */
    @Calculated({ relations: ['lines', 'surcharges', 'shippingLines'] })
    get taxSummary(): OrderTaxSummary[] {
        this.throwIfLinesNotJoined('taxSummary');
        this.throwIfSurchargesNotJoined('taxSummary');
        const { orderTaxCalculationStrategy } = getConfig().taxOptions;
        return orderTaxCalculationStrategy.calculateTaxSummary(this);
    }

    private throwIfLinesNotJoined(propertyName: keyof Order) {
        if (this.lines == null) {
            const errorMessage = [
                `The property "${propertyName}" on the Order entity requires the Order.lines relation to be joined.`,
                "This can be done with the EntityHydratorService: `await entityHydratorService.hydrate(ctx, order, { relations: ['lines'] })`",
            ];

            throw new InternalServerError(errorMessage.join('\n'));
        }
    }
    private throwIfSurchargesNotJoined(propertyName: keyof Order) {
        if (this.surcharges == null) {
            const errorMessage = [
                `The property "${propertyName}" on the Order entity requires the Order.surcharges relation to be joined.`,
                "This can be done with the EntityHydratorService: `await entityHydratorService.hydrate(ctx, order, { relations: ['surcharges'] })`",
            ];

            throw new InternalServerError(errorMessage.join('\n'));
        }
    }
}
