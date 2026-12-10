import type { TaxLine } from '@vendure/common/lib/generated-types';
import { DeepPartial, Money, Order, VendureEntity } from '@vendure/core';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

/**
 * @description
 * A surcharge that the v4 upgrade adds to an order, such as a rounding difference, prepared ahead
 * of the upgrade. Its columns are those of a v4 `surcharge` row: the upgrade copies the rows into
 * `surcharge` and drops this table.
 *
 * Part of layout 1. Registered by {@link V4UpgradePlugin}.
 *
 * @docsCategory core plugins/V4-UpgradePlugin
 * @docsPage Layouts
 */
@Entity('v4_staged_surcharge')
export class V4StagedSurcharge extends VendureEntity {
    constructor(input?: DeepPartial<V4StagedSurcharge>) {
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

    /**
     * `INTENT` or `PRICING`, as the v4 `Surcharge.source`. Null, read as `INTENT`, for the
     * surcharges of the v4 migration.
     */
    @Column('varchar', { nullable: true })
    source: string | null;

    @Money()
    price: number;

    @Money()
    priceWithTax: number;
}
