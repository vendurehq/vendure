import { Adjustment, Discount, TaxLine } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { summate } from '@vendure/common/lib/shared-utils';
import { BeforeInsert, Column, Entity, Index, ManyToOne, OneToMany } from 'typeorm';

import { Calculated } from '../../common/calculated-decorator';
import { PricedCharge } from '../../common/order-pricing/order-price-snapshot-types';
import { shippingLineTaxableTotal } from '../../common/order-pricing/price-arithmetic';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomShippingLineFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { Money } from '../money.decorator';
import { groupDiscounts, OrderLine } from '../order-line/order-line.entity';
import { Order } from '../order/order.entity';
import { ShippingMethod } from '../shipping-method/shipping-method.entity';

/**
 * @description
 * A ShippingLine is created when a {@link ShippingMethod} is applied to an {@link Order}.
 * It contains information about the price of the shipping method, any discounts that were
 * applied, and the resulting tax on the shipping method.
 *
 * @docsCategory entities
 */
@Entity()
export class ShippingLine extends VendureEntity implements HasCustomFields {
    constructor(input?: DeepPartial<ShippingLine>) {
        super(input);
    }

    @EntityId({ nullable: true })
    shippingMethodId: ID | null;

    @Index()
    @ManyToOne(type => ShippingMethod)
    shippingMethod: ShippingMethod | null;

    @Index()
    @ManyToOne(type => Order, order => order.shippingLines, { onDelete: 'CASCADE' })
    order: Order;

    @Money()
    listPrice: number;

    @Column()
    listPriceIncludesTax: boolean;

    @Column('simple-json')
    adjustments: Adjustment[];

    @Column('simple-json')
    taxLines: TaxLine[];

    /**
     * @description
     * The `code` of the ShippingOption chosen from those offered by the {@link ShippingMethod},
     * if its {@link ShippingCalculator} returns several. `null` when the calculator returns a single
     * result without a code.
     *
     * @since 4.0.0
     */
    @Column({ type: 'varchar', nullable: true })
    shippingOptionCode: string | null;

    /**
     * @description
     * The `name` of the chosen ShippingOption as returned by the {@link ShippingCalculator}, kept so
     * the option can be shown, e.g. in order confirmations, without calling the calculator again.
     *
     * @since 4.0.0
     */
    @Column({ type: 'varchar', nullable: true })
    shippingOptionName: string | null;

    @OneToMany(type => OrderLine, orderLine => orderLine.shippingLine)
    orderLines: OrderLine[];

    @Column(type => CustomShippingLineFields)
    customFields: CustomShippingLineFields;

    /**
     * @description
     * The price of the shipping, excluding tax and discounts.
     */
    @Money({ default: 0 })
    price: number;

    /**
     * @description
     * The price of the shipping, including tax but excluding discounts.
     */
    @Money({ default: 0 })
    priceWithTax: number;

    /**
     * @description
     * The price of the shipping including its discounts, excluding tax.
     */
    @Money({ default: 0 })
    discountedPrice: number;

    /**
     * @description
     * The price of the shipping including its discounts and tax.
     */
    @Money({ default: 0 })
    discountedPriceWithTax: number;

    /**
     * @description
     * Positive amounts on the shipping that are not part of its price.
     *
     * @since 4.0.0
     */
    @Column('simple-json')
    charges: PricedCharge[];

    @Calculated()
    get taxRate(): number {
        return summate(this.taxLines ?? [], 'taxRate');
    }

    @Calculated()
    get discounts(): Discount[] {
        return groupDiscounts(this.adjustments);
    }

    @BeforeInsert()
    protected setEmptyCharges() {
        this.charges = this.charges ?? [];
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
        return shippingLineTaxableTotal(this);
    }
}
