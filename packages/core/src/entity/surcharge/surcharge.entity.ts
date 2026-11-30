import { TaxLine } from '@vendure/common/lib/generated-types';
import { DeepPartial } from '@vendure/common/lib/shared-types';
import { summate } from '@vendure/common/lib/shared-utils';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

import { Calculated } from '../../common/calculated-decorator';
import { SurchargeSource, SurchargeType } from '../../common/order-pricing/order-price-snapshot-types';
import { roundMoney } from '../../common/round-money';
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

    /**
     * @description
     * `surcharge` (the default), `rounding` or `fee`. A plugin can add its own types.
     */
    @Column({ type: 'varchar', nullable: true })
    type: SurchargeType;

    /**
     * @description
     * `intent` for a surcharge an admin or a plugin added, `pricing` for one the
     * OrderPricingStrategy returned as its own part. Every pricing run replaces the `pricing`
     * surcharges. Null on rows written before v4, which count as `intent`.
     */
    @Column({ type: 'varchar', nullable: true })
    source: SurchargeSource | null;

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

    // The stored prices (RFC OSS-1571, 6.1), set by the OrderPricingStrategy.

    @Money({ nullable: true })
    price: number;

    @Money({ nullable: true })
    priceWithTax: number;

    getTaxableTotal(): number {
        return roundMoney(this.listPrice);
    }

    @Calculated()
    get taxRate(): number {
        return summate(this.taxLines, 'taxRate');
    }
}
