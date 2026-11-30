import { DeepPartial } from '@vendure/common/lib/shared-types';
import { ChildEntity, Column } from 'typeorm';

import {
    PricedAdjustment,
    PricedCharge,
    SnapshotTaxLine,
} from '../../common/order-pricing/order-price-snapshot-types';
import { Money } from '../money.decorator';

import { OrderLineReference } from './order-line-reference.entity';

/**
 * @description
 * Records the value of the units that one cancellation removed from an {@link OrderLine}: the
 * difference between the line in the snapshot before and after the cancellation (RFC OSS-1571,
 * 6.4). It holds the quantity, the line price, each discount and charge share, each tax line and
 * the prorated net and gross. Refunds of cancelled units read it, so a later repricing does not
 * alter what they are worth, and the next cancellation of the line rounds cumulatively from it.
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

    @Money({ nullable: true })
    linePrice: number;

    @Money({ nullable: true })
    linePriceWithTax: number;

    @Column('simple-json', { nullable: true })
    adjustments: PricedAdjustment[] | null;

    @Column('simple-json', { nullable: true })
    charges: PricedCharge[] | null;

    @Column('simple-json', { nullable: true })
    taxLines: SnapshotTaxLine[] | null;
}
