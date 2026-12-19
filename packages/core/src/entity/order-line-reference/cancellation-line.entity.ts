import { DeepPartial } from '@vendure/common/lib/shared-types';
import { ChildEntity, Column } from 'typeorm';

import { Money } from '../money.decorator';

import { OrderLineReference } from './order-line-reference.entity';

/**
 * @description
 * Records the value of the units that one cancellation removed from an {@link OrderLine},
 * including discounts. Vendure records it for every partial or full cancellation. When
 * `pricedExactly` is true, refunds of these units use it, so a later repricing or promotion change
 * does not alter the refund for units that were already cancelled.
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
     * True if the line had a quote from `calculateLinePrices` or absolute tax amounts when it was cancelled.
     * False or null (a row written before this column existed) means refunds use the recorded value only
     * if the line is priced that way at refund time, and `proratedUnitPriceWithTax` otherwise.
     */
    @Column({ type: 'boolean', nullable: true })
    pricedExactly: boolean | null;
}
