import { SurchargeSource, TaxLine } from '@vendure/common/lib/generated-types';
import { DeepPartial } from '@vendure/common/lib/shared-types';
import { summate } from '@vendure/common/lib/shared-utils';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

import { Calculated } from '../../common/calculated-decorator';
import { roundMoney } from '../../common/round-money';
import { SurchargeType } from '../../service/helpers/order-pricing/order-price-snapshot-types';
import { VendureEntity } from '../base/base.entity';
import { Money } from '../money.decorator';
import { OrderModification } from '../order-modification/order-modification.entity';
import { Order } from '../order/order.entity';

/**
 * @description
 * A Surcharge represents an arbitrary extra item on an {@link Order} which is not
 * a ProductVariant. It can be used to e.g. represent payment-related surcharges.
 *
 * @docsCategory entities
 */
@Entity()
export class Surcharge extends VendureEntity {
    constructor(input?: DeepPartial<Surcharge>) {
        super(input);
    }

    @Column()
    description: string;

    @Money()
    listPrice: number;

    @Column()
    listPriceIncludesTax: boolean;

    @Column()
    sku: string;

    @Column('simple-json')
    taxLines: TaxLine[];

    // TypeORM's default 'nullify' sets `orderId` to null on every Surcharge row missing from
    // the in-memory `Order.surcharges` array, which is a snapshot from the time the Order was
    // loaded: a Surcharge added since, by an event handler or by a concurrent request, is
    // detached by the next save of that Order. `OrderService.removeSurchargeFromOrder` deletes
    // the row, so nothing needs the nullify.
    @Index()
    @ManyToOne(type => Order, order => order.surcharges, {
        onDelete: 'CASCADE',
        orphanedRowAction: 'disable',
    })
    order: Order;

    @Index()
    @ManyToOne(type => OrderModification, orderModification => orderModification.surcharges)
    orderModification: OrderModification;

    /**
     * @description
     * What the Surcharge is for. `surcharge` is the default; an {@link OrderPricingStrategy} can
     * use its own types, such as `rounding` or `fee`.
     *
     * @since 4.0.0
     */
    @Column({ type: 'varchar', default: 'surcharge' })
    type: SurchargeType;

    /**
     * @description
     * Who owns the Surcharge: `INTENT` for one that an admin or a plugin added, `PRICING` for a
     * part that the {@link OrderPricingStrategy} returned. Each pricing run replaces the values of
     * the `PRICING` surcharges, and they keep their IDs while the strategy returns as many. Null on
     * rows that were written before v4, which count as `INTENT`.
     *
     * @since 4.0.0
     */
    @Column({ type: 'varchar', nullable: true })
    source: SurchargeSource | null;

    /**
     * @description
     * The price of the Surcharge, excluding tax.
     */
    @Money({ default: 0 })
    price: number;

    /**
     * @description
     * The price of the Surcharge, including tax.
     */
    @Money({ default: 0 })
    priceWithTax: number;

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

    @Calculated()
    get taxRate(): number {
        return summate(this.taxLines ?? [], 'taxRate');
    }
}
