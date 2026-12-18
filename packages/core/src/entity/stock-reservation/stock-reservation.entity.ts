import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

import { VendureEntity } from '../base/base.entity';
import { EntityId } from '../entity-id.decorator';
import { OrderLine } from '../order-line/order-line.entity';
import { Order } from '../order/order.entity';
import { ProductVariant } from '../product-variant/product-variant.entity';
import { Seller } from '../seller/seller.entity';

/**
 * @description
 * A StockReservation holds units of a {@link ProductVariant} for a limited time, so that they
 * cannot be sold to someone else. It is not tied to a {@link StockLocation}: the
 * {@link StockLocationStrategy} chooses the location when the stock is allocated.
 *
 * A reservation is active while `expiresAt` is in the future. An expired reservation does not
 * count, whether or not it has been deleted yet.
 *
 * The {@link StockReservationStrategy} creates the reservations of the lines of an active Order.
 * Plugins hold stock with `StockReservationService.holdStock()`, which sets the `holder`.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@Entity()
@Index(['productVariantId', 'expiresAt'])
@Index(['orderLineId', 'productVariantId'], { unique: true })
export class StockReservation extends VendureEntity {
    constructor(input?: DeepPartial<StockReservation>) {
        super(input);
    }

    @ManyToOne(type => ProductVariant, { onDelete: 'CASCADE' })
    productVariant: ProductVariant;

    @EntityId()
    productVariantId: ID;

    /**
     * @description
     * The {@link Seller} of the offer whose stock is reserved, or `null` for the shop's own offer.
     */
    @Index()
    @ManyToOne(type => Seller, { nullable: true, onDelete: 'CASCADE' })
    seller?: Seller | null;

    @EntityId({ nullable: true })
    sellerId?: ID | null;

    /**
     * @description
     * The Order of the line which holds the reservation, or `null` for a hold made with
     * `StockReservationService.holdStock()`.
     */
    @Index()
    @ManyToOne(type => Order, { nullable: true, onDelete: 'CASCADE' })
    order?: Order | null;

    @EntityId({ nullable: true })
    orderId?: ID | null;

    @ManyToOne(type => OrderLine, { nullable: true, onDelete: 'CASCADE' })
    orderLine?: OrderLine | null;

    @EntityId({ nullable: true })
    orderLineId?: ID | null;

    /**
     * @description
     * The key of a hold made with `StockReservationService.holdStock()`, for example `quote:42`.
     * `null` for the reservation of an OrderLine.
     */
    @Index()
    @Column({ type: 'varchar', nullable: true })
    holder?: string | null;

    @Column()
    quantity: number;

    @Index()
    @Column({ type: Date })
    expiresAt: Date;
}
