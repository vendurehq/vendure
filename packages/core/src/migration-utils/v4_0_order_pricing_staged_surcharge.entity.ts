import { TaxLine } from '@vendure/common/lib/generated-types';
import { DeepPartial } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

import { VendureEntity } from '../entity/base/base.entity';
import { Money } from '../entity/money.decorator';
import { Order } from '../entity/order/order.entity';

// Plan B staging table (Linear OSS-1818; filled by the 3.9.x pre-backfill, OSS-1836).
/**
 * @description
 * Holds the surcharges that the v4 migration adds to existing orders, when they are computed on a
 * running 3.x server. The migration adds a surcharge to an order whose stored totals differ from
 * the sum of its parts (a rounding or other difference). 3.x reads the `surcharge` table, so these
 * rows wait here until the v4 migration copies them into `surcharge` and drops this table.
 *
 * The columns are those of a v4 `surcharge` row. Registered by {@link V4PricingSnapshotPlugin}.
 * Like {@link V4_ORDER_PRICING_COLUMNS}, the table doesn't change after the 3.9.0 release.
 *
 * @since 3.9.0
 * @docsCategory migration
 * @docsPage v4PricingSnapshotColumns
 */
@Entity('v4_pricing_staged_surcharge')
export class V4PricingStagedSurcharge extends VendureEntity {
    constructor(input?: DeepPartial<V4PricingStagedSurcharge>) {
        super(input);
    }

    @Index()
    @ManyToOne(type => Order, { onDelete: 'CASCADE' })
    order: Order;

    @Column()
    description: string;

    @Column()
    sku: string;

    @Money()
    listPrice: number;

    @Column()
    listPriceIncludesTax: boolean;

    @Column('simple-json')
    taxLines: TaxLine[];

    /** `surcharge`, `rounding` or `fee`, as the v4 `Surcharge.type`. */
    @Column('varchar')
    type: string;

    /** `intent` or `pricing`, as the v4 `Surcharge.source`. */
    @Column('varchar')
    source: string;

    @Money()
    price: number;

    @Money()
    priceWithTax: number;
}
