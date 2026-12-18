import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, ManyToOne, OneToMany } from 'typeorm';

import { Asset } from '../asset/asset.entity';
import { VendureEntity } from '../base/base.entity';
import { EntityId } from '../entity-id.decorator';
import { OrderLine } from '../order-line/order-line.entity';
import { Order } from '../order/order.entity';
import { ProductVariant } from '../product-variant/product-variant.entity';
import { Seller } from '../seller/seller.entity';

/**
 * @description
 * A kit (see {@link VariantComponentStrategy}) on an {@link Order}. The kit itself is not an
 * OrderLine: each of its components is one OrderLine of the group, with the quantity of the kit
 * multiplied by the `groupQuantity` of the line. The group keeps a copy of the name, SKU and
 * featured asset of the kit, as they were when the group was created.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@Entity()
export class OrderLineGroup extends VendureEntity {
    constructor(input?: DeepPartial<OrderLineGroup>) {
        super(input);
    }

    @Index()
    @ManyToOne(type => Order, order => order.lineGroups, { onDelete: 'CASCADE' })
    order: Order;

    @EntityId()
    orderId: ID;

    /**
     * @description
     * The ProductVariant of the kit.
     */
    @Index()
    @ManyToOne(type => ProductVariant, { onDelete: 'CASCADE' })
    productVariant: ProductVariant;

    @EntityId()
    productVariantId: ID;

    /**
     * @description
     * The {@link Seller} whose offer the kit is, or `null` for the shop's own offer. Each line of
     * the group has the same Seller.
     */
    @Index()
    @ManyToOne(type => Seller, { nullable: true, onDelete: 'SET NULL' })
    seller?: Seller | null;

    @EntityId({ nullable: true })
    sellerId?: ID | null;

    /**
     * @description
     * The units of the kit. A cancellation of the lines of a placed Order does not change it, but
     * an `adjustOrderLineGroups` row of an Order modification does.
     */
    @Column()
    quantity: number;

    /**
     * @description
     * The name of the kit, in the language of the request which created the group.
     */
    @Column()
    name: string;

    @Column()
    sku: string;

    @Index()
    @ManyToOne(type => Asset, { nullable: true, onDelete: 'SET NULL' })
    featuredAsset?: Asset | null;

    @EntityId({ nullable: true })
    featuredAssetId?: ID | null;

    @OneToMany(type => OrderLine, line => line.group)
    lines: OrderLine[];
}
