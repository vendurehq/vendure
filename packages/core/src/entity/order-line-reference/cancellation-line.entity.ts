import { Adjustment } from '@vendure/common/lib/generated-types';
import { DeepPartial } from '@vendure/common/lib/shared-types';
import { ChildEntity, Column } from 'typeorm';

import { PricedCharge, SnapshotTaxLine } from '../../common/order-pricing/order-price-snapshot-types';
import { Money } from '../money.decorator';

import { OrderLineReference } from './order-line-reference.entity';

/**
 * @description
 * Records the value of the units that one cancellation removed from an {@link OrderLine},
 * including discounts. Vendure records it for every partial or full cancellation. Refunds of a
 * line priced by `OrderItemPriceCalculationStrategy.calculateLinePrices` use it, so a later
 * repricing or promotion change does not alter the refund for units that were already cancelled.
 *
 * This is unrelated to the `Cancellation` stock movement, which Vendure creates per stock
 * location and only for allocated units.
 *
 * @internal
 */
@ChildEntity()
export class CancellationLine extends OrderLineReference {
    constructor(input?: DeepPartial<CancellationLine>) {
        super(input);
    }

    @Money({ nullable: true })
    price: number;

    @Money({ nullable: true })
    priceWithTax: number;

    /**
     * @description
     * The net value of the cancelled units, including their discounts and charges.
     *
     * @since 4.0.0
     */
    @Money({ nullable: true })
    linePrice: number | null;

    /**
     * @description
     * The gross value of the cancelled units, including their discounts and charges.
     *
     * @since 4.0.0
     */
    @Money({ nullable: true })
    linePriceWithTax: number | null;

    /**
     * @description
     * The share of the line's adjustments that the cancelled units took with them.
     *
     * @since 4.0.0
     */
    @Column('simple-json', { nullable: true })
    adjustments: Adjustment[] | null;

    /**
     * @description
     * The share of the line's charges that the cancelled units took with them.
     *
     * @since 4.0.0
     */
    @Column('simple-json', { nullable: true })
    charges: PricedCharge[] | null;

    /**
     * @description
     * The tax of the cancelled units.
     *
     * @since 4.0.0
     */
    @Column('simple-json', { nullable: true })
    taxLines: SnapshotTaxLine[] | null;
}
