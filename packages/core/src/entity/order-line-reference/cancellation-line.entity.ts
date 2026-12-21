import { Adjustment } from '@vendure/common/lib/generated-types';
import { DeepPartial } from '@vendure/common/lib/shared-types';
import { ChildEntity, Column } from 'typeorm';

import { PricedCharge, PricedTaxLine } from '../../service/helpers/order-pricing/order-price-snapshot-types';
import { Money } from '../money.decorator';

import { OrderLineReference } from './order-line-reference.entity';

/**
 * @description
 * Records the value of the units that one cancellation removed from an {@link OrderLine}: the
 * line in the stored price snapshot before the cancellation minus the line after it. Vendure
 * records it for every partial or full cancellation. Refunds of cancelled units read it, so a
 * later repricing or promotion change does not alter the refund for units that were already
 * cancelled.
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

    /**
     * @description
     * The net value of the cancelled units, including their discounts and charges: their part of
     * the line's `proratedLinePrice`.
     */
    @Money({ nullable: true })
    price: number;

    /**
     * @description
     * The gross value of the cancelled units, including their discounts and charges: their part of
     * the line's `proratedLinePriceWithTax`. This is what a refund of the units suggests.
     */
    @Money({ nullable: true })
    priceWithTax: number;

    /**
     * @description
     * The net value of the cancelled units before their discounts and charges: their part of the
     * line's `linePrice`.
     *
     * @since 4.0.0
     */
    @Money({ nullable: true })
    linePrice: number | null;

    /**
     * @description
     * The gross value of the cancelled units before their discounts and charges: their part of
     * the line's `linePriceWithTax`.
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
     * The tax of the cancelled units, without the tax of their charges, which the charges carry.
     *
     * @since 4.0.0
     */
    @Column('simple-json', { nullable: true })
    taxLines: PricedTaxLine[] | null;
}
