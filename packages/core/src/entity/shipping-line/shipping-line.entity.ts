import { Adjustment, Discount, TaxLine } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { summate } from '@vendure/common/lib/shared-utils';
import { Column, Entity, Index, ManyToOne, OneToMany } from 'typeorm';

import { Calculated } from '../../common/calculated-decorator';
import {
    PricedAdjustment,
    PricedCharge,
    SnapshotTaxLine,
} from '../../common/order-pricing/order-price-snapshot-types';
import {
    shippingLineDiscounts,
    shippingLinePriceValues,
    shippingLineTaxableTotal,
} from '../../common/order-pricing/price-arithmetic';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomShippingLineFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { Money } from '../money.decorator';
import { Order } from '../order/order.entity';
import { OrderLine } from '../order-line/order-line.entity';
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

    @EntityId()
    shippingMethodId: ID | null;

    @Index()
    @ManyToOne(type => ShippingMethod)
    shippingMethod: ShippingMethod;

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

    // ---------------------------------------------------------------------------------------
    // v4 price snapshot (RFC OSS-1571, 6.1). Spike A shadow mode: written by the
    // OrderPricingStrategy next to the v3 getters. The `snapshot*` properties are renamed to
    // the getter names when the getters are removed.
    // ---------------------------------------------------------------------------------------

    @Money({ nullable: true })
    snapshotPrice: number | null;

    @Money({ nullable: true })
    snapshotPriceWithTax: number | null;

    @Money({ nullable: true })
    snapshotDiscountedPrice: number | null;

    @Money({ nullable: true })
    snapshotDiscountedPriceWithTax: number | null;

    @Column('simple-json', { nullable: true })
    snapshotAdjustments: PricedAdjustment[] | null;

    @Column('simple-json', { nullable: true })
    charges: PricedCharge[] | null;

    @Column('simple-json', { nullable: true })
    snapshotTaxLines: SnapshotTaxLine[] | null;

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

    @Calculated()
    get price(): number {
        return shippingLinePriceValues(this).price;
    }

    @Calculated()
    get priceWithTax(): number {
        return shippingLinePriceValues(this).priceWithTax;
    }

    @Calculated()
    get discountedPrice(): number {
        return shippingLinePriceValues(this).discountedPrice;
    }

    @Calculated()
    get discountedPriceWithTax(): number {
        return shippingLinePriceValues(this).discountedPriceWithTax;
    }

    @Calculated()
    get taxRate(): number {
        return summate(this.taxLines, 'taxRate');
    }

    @Calculated()
    get discounts(): Discount[] {
        return shippingLineDiscounts(this);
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
