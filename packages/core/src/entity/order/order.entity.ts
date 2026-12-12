import {
    CurrencyCode,
    Discount,
    OrderAddress,
    OrderTaxSummary,
    OrderType,
} from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { summate } from '@vendure/common/lib/shared-utils';
import { BeforeInsert, Column, Entity, Index, JoinTable, ManyToMany, ManyToOne, OneToMany } from 'typeorm';

import type { RequestContext } from '../../api/common/request-context';
import { Calculated } from '../../common/calculated-decorator';
import { InternalServerError } from '../../common/error/errors';
import { OrderPricingStatus, PricedCharge } from '../../common/order-pricing/order-price-snapshot-types';
import { ChannelAware } from '../../common/types/common-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import type { OrderPricingProblem } from '../../config/order/order-pricing-strategy';
import { OrderState } from '../../service/helpers/order-state-machine/order-state';
import { VendureEntity } from '../base/base.entity';
import {
    ChannelCustomFieldsOptions,
    readChannelCustomFields,
} from '../channel-assignment/channel-custom-fields';
import { Channel } from '../channel/channel.entity';
import { CustomOrderFields } from '../custom-entity-fields';
import { Customer } from '../customer/customer.entity';
import { EntityId } from '../entity-id.decorator';
import { Fulfillment } from '../fulfillment/fulfillment.entity';
import { Market } from '../market/market.entity';
import { Money } from '../money.decorator';
import { OrderLineGroup } from '../order-line-group/order-line-group.entity';
import { OrderLine } from '../order-line/order-line.entity';
import { OrderModification } from '../order-modification/order-modification.entity';
import { Payment } from '../payment/payment.entity';
import { Promotion } from '../promotion/promotion.entity';
import { SalesChannel } from '../sales-channel/sales-channel.entity';
import { Seller } from '../seller/seller.entity';
import { ShippingLine } from '../shipping-line/shipping-line.entity';
import { StockLocation } from '../stock-location/stock-location.entity';
import { Store } from '../store/store.entity';
import { Surcharge } from '../surcharge/surcharge.entity';
import { Zone } from '../zone/zone.entity';

/**
 * @description
 * The tax target of a {@link Seller}'s lines the last time an Order was calculated, stored in
 * `Order.sellerTaxTargets`.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export interface OrderSellerTaxTarget {
    sellerId: ID;
    /**
     * @description
     * The tax Zone of the Seller's lines.
     */
    taxZoneId: ID;
    /**
     * @description
     * The tax country of the Seller's lines, or an empty string if there was none.
     */
    taxCountryCode: string;
}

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

    /**
     * @description
     * The {@link Store} the Order belongs to. It is set when the Order is created, from the Store
     * of the context. A seller Order belongs to the seller's Store.
     *
     * The column is nullable only so that the v4 migration can add it to a v3 database before
     * the Stores exist. `migrateOrdersToStores()` fills it, and Vendure always sets it.
     *
     * @since 4.0.0
     */
    // TODO(v4-channels P11-2): non-null, with StoreRecordColumns. Order reads filter on this column already; registering Order as a Store record waits for it to be NOT NULL.
    @Index()
    @ManyToOne(type => Store, { nullable: true, onDelete: 'RESTRICT' })
    store?: Store | null;

    @EntityId({ nullable: true })
    storeId?: ID | null;

    /**
     * @description
     * The {@link Market} of the Order. Its prices, promotions, shipping and taxes are those of
     * this Market, and its `currencyCode` is the Market's currency. It is the Market of the context
     * the Order is created in, and follows the context's Market until the Order has lines. After
     * that, only `OrderService.setOrderMarket()` moves it to another Market.
     *
     * @since 4.0.0
     */
    @Index()
    @ManyToOne(type => Market, { nullable: true, onDelete: 'RESTRICT' })
    market?: Market | null;

    @EntityId({ nullable: true })
    marketId?: ID | null;

    /**
     * @description
     * The {@link SalesChannel} the Order was placed through, if the context it was created in had
     * one. It is `null` once that SalesChannel is deleted.
     *
     * @since 4.0.0
     */
    @Index()
    @ManyToOne(type => SalesChannel, { nullable: true, onDelete: 'SET NULL' })
    salesChannel?: SalesChannel | null;

    @EntityId({ nullable: true })
    salesChannelId?: ID | null;

    /**
     * @description
     * Where the customer collects the Order. Stock for the Order is then allocated from this
     * StockLocation only. Set with `OrderService.setCollectAtStockLocation()`.
     *
     * @since 4.0.0
     */
    @Index()
    @ManyToOne(type => StockLocation, { nullable: true, onDelete: 'SET NULL' })
    collectAtStockLocation?: StockLocation | null;

    @EntityId({ nullable: true })
    collectAtStockLocationId?: ID | null;

    @OneToMany(type => Order, sellerOrder => sellerOrder.aggregateOrder)
    sellerOrders: Order[];

    @Index()
    @ManyToOne(type => Order, aggregateOrder => aggregateOrder.sellerOrders)
    aggregateOrder?: Order;

    @EntityId({ nullable: true })
    aggregateOrderId?: ID;

    /**
     * @description
     * The {@link Seller} of a seller Order, which holds the lines of that Seller split from its
     * aggregate Order. A seller Order belongs to the Store and Market of its aggregate Order. `null`
     * for any other Order.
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
     * {@link OrderService.repriceOrder}, or its lines' prices last changed by a cancellation
     * or an order modification. Used by the configured {@link OrderRecalculationStrategy}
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
     * The kits on the Order (see {@link VariantComponentStrategy}). Their components are in `lines`.
     *
     * @since 4.0.0
     */
    @OneToMany(type => OrderLineGroup, group => group.order)
    lineGroups: OrderLineGroup[];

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
     * Returns the values of the Order's Store-scoped custom fields in a Channel, or `undefined` if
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

    /**
     * @description
     * The tax target of each {@link Seller} with lines on the Order, the last time the Order was
     * calculated: the Zone and the country that the {@link TaxZoneStrategy} gave for the Seller's
     * {@link TaxOrigin}. They are to a Seller's lines what `taxZoneId` and `taxCountryCode` are to
     * the shop's lines. In a Market whose prices include tax, when a Seller's target changes while
     * the Order is a cart, the Seller's lines are priced again, so that their prices are converted
     * between gross and net. A placed Order keeps the tax its lines were paid with. `null` until
     * the first calculation with a Seller's line.
     *
     * @since 4.0.0
     */
    @Column('simple-json', { nullable: true })
    sellerTaxTargets?: OrderSellerTaxTarget[] | null;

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
     * sum of {@link OrderLine}'s `discountedLinePrice` values. Surcharges are not included: they
     * are in `surchargeTotal`.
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
     * The charges of the lines.
     *
     * @since 4.0.0
     */
    @Calculated({ relations: ['lines'] })
    get charges(): PricedCharge[] {
        this.throwIfLinesNotJoined('charges');
        return (this.lines ?? []).flatMap(line => line.charges ?? []);
    }

    /**
     * @description
     * The total of all the `surcharges`, excluding tax.
     *
     * @since 4.0.0
     */
    @Money({ default: 0 })
    surchargeTotal: number;

    /**
     * @description
     * The total of all the `surcharges`, including tax.
     *
     * @since 4.0.0
     */
    @Money({ default: 0 })
    surchargeTotalWithTax: number;

    /**
     * @description
     * Equal to `subTotal` plus `surchargeTotal` plus `shipping`.
     */
    @Money({ default: 0 })
    total: number;

    /**
     * @description
     * The final payable amount. Equal to `subTotalWithTax` plus `surchargeTotalWithTax` plus
     * `shippingWithTax`.
     */
    @Money({ default: 0 })
    totalWithTax: number;

    /**
     * @description
     * `final` when the prices are settled, `estimate` when the {@link OrderPricingStrategy} could
     * only estimate them, for example while an external price service is unavailable.
     *
     * @since 4.0.0
     */
    @Column({ type: 'varchar', default: 'final' })
    pricingStatus: OrderPricingStatus;

    /**
     * @description
     * Data that the {@link OrderPricingStrategy} stores with the prices. Vendure does not read it.
     *
     * @since 4.0.0
     */
    @Column('simple-json', { nullable: true })
    pricingMeta: Record<string, any> | null;

    /**
     * @description
     * The `pricingKey`s of the lines that the {@link OrderPricingStrategy} owns and that the
     * customer removed. Vendure doesn't add these lines again while the strategy asks for them in
     * `afterPricing`, and forgets a key once the strategy stops asking for it.
     *
     * @since 4.0.0
     */
    @Column('simple-json', { nullable: true })
    refusedPricingKeys: string[] | null;

    /**
     * @description
     * The problems that the {@link OrderPricingStrategy} reported in the last pricing run, if any.
     *
     * @since 4.0.0
     */
    @Column('simple-json', { nullable: true })
    pricingProblems: OrderPricingProblem[] | null;

    /**
     * @description
     * A summary of the taxes of this Order, stored with its prices.
     */
    @Column('simple-json')
    taxSummary: OrderTaxSummary[];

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

    @BeforeInsert()
    protected setEmptyTaxSummary() {
        this.taxSummary = this.taxSummary ?? [];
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
}
