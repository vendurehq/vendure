import { TaxLine } from '@vendure/common/lib/generated-types';
import { DeepPartial } from '@vendure/common/lib/shared-types';
import { summate } from '@vendure/common/lib/shared-utils';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

import { Calculated } from '../../common/calculated-decorator';
import { SnapshotTaxLine, SurchargeType } from '../../common/order-pricing/order-price-snapshot-types';
import { surchargePriceValues } from '../../common/order-pricing/price-arithmetic';
import { roundMoney } from '../../common/round-money';
import { VendureEntity } from '../base/base.entity';
import { Money } from '../money.decorator';
import { Order } from '../order/order.entity';
import { OrderModification } from '../order-modification/order-modification.entity';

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

    // ---------------------------------------------------------------------------------------
    // v4 price snapshot (RFC OSS-1571, 6.1). Spike A shadow mode: written by the
    // OrderPricingStrategy next to the v3 getters. The `snapshot*` properties are renamed to
    // the getter names when the getters are removed.
    // ---------------------------------------------------------------------------------------

    /**
     * @description
     * `surcharge` (the default), `rounding` or `fee`. A plugin can add its own types.
     */
    @Column({ type: 'varchar', default: 'surcharge' })
    type: SurchargeType;

    @Money({ nullable: true })
    snapshotPrice: number | null;

    @Money({ nullable: true })
    snapshotPriceWithTax: number | null;

    @Column('simple-json', { nullable: true })
    snapshotTaxLines: SnapshotTaxLine[] | null;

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

    @Calculated()
    get price(): number {
        return surchargePriceValues(this).price;
    }

    @Calculated()
    get priceWithTax(): number {
        return surchargePriceValues(this).priceWithTax;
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

    @Calculated()
    get taxRate(): number {
        return summate(this.taxLines, 'taxRate');
    }
}
