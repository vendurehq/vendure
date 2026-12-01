import { TaxLine } from '@vendure/common/lib/generated-types';
import { DeepPartial } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

import { VendureEntity } from '../entity/base/base.entity';
import { Money } from '../entity/money.decorator';
import { Order } from '../entity/order/order.entity';

/**
 * @description
 * Plan B staging table (RFC OSS-1571, 6.8). The v4 backfill adds a surcharge to an order whose
 * stored totals differ from the sum of its parts (a rounding or migration difference). 3.9 reads
 * the `surcharge` table, so the 3.9 pre-backfill writes these surcharges here instead. The v4
 * migration copies the rows into `surcharge` and drops this table.
 *
 * The columns are those of a v4 `surcharge` row. Registered by {@link V4PricingSnapshotPlugin}.
 * The table is frozen at the 3.9.0 release, as the columns of {@link V4_ORDER_PRICING_COLUMNS} are.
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
