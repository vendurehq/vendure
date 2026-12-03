import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

import { VendureEntity } from '../base/base.entity';
import { registerAssignmentEntity } from '../channel-assignment/channel-assignment-registry';
import { CustomProductVariantFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { ScopeKeyColumn } from '../owner/scope-key-column.decorator';
import { Product } from '../product/product.entity';
import { ProductVariant } from '../product-variant/product-variant.entity';
import { Seller } from '../seller/seller.entity';
import { Store } from '../store/store.entity';

/**
 * @description
 * The status of a {@link Listing}.
 *
 * - `PENDING`: waiting for approval. The variant is not on sale in the Store.
 * - `APPROVED`: the variant is on sale in the Store, if it is also enabled.
 * - `PAUSED`: taken off sale in the Store.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export enum ListingStatus {
    PENDING = 'PENDING',
    APPROVED = 'APPROVED',
    PAUSED = 'PAUSED',
}

/**
 * @description
 * An offer of a {@link ProductVariant} in a {@link Store}: one row per (variant, Store, Seller).
 * A Listing with no Seller is the shop's own offer. Its `status` says whether the variant is on
 * sale in the Store.
 *
 * A Store lists some variants without a row:
 *
 * - the variants of a global Product, in a Store whose `globalCatalog` is `ALL`;
 * - the variants of a Product the Store owns, in that Store.
 *
 * Such a variant is listed as if it had an `APPROVED` Listing. Pausing it there writes a row with
 * `PAUSED`. In a Store whose `globalCatalog` is `SELECTED`, a global variant is listed only with a
 * Listing row.
 *
 * The shop's Listing also holds the values of the variant's channel-scoped custom fields in the
 * Store, in `customFields`.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@Entity()
@Index(['productVariantId', 'storeId', 'sellerScopeKey'], { unique: true })
@Index(['storeId', 'productVariantId'])
export class Listing extends VendureEntity {
    constructor(input?: DeepPartial<Listing>) {
        super(input);
    }

    @ManyToOne(type => ProductVariant, { onDelete: 'CASCADE' })
    productVariant: ProductVariant;

    @EntityId()
    productVariantId: ID;

    // Store rows are only deleted with their Channel, which deletes the Store's Listings first.
    @ManyToOne(type => Store, { onDelete: 'NO ACTION' })
    store: Store;

    @EntityId()
    storeId: ID;

    /**
     * @description
     * The Seller of the offer, or `null` for the shop's own offer.
     */
    @Index()
    @ManyToOne(type => Seller, { nullable: true, onDelete: 'RESTRICT' })
    seller: Seller | null;

    @EntityId({ nullable: true })
    sellerId: ID | null;

    /**
     * @description
     * The Seller as one key, so that a Listing is unique per (variant, Store, Seller), also with no
     * Seller. See {@link ScopeKeyColumn}.
     */
    @ScopeKeyColumn(['sellerId'])
    readonly sellerScopeKey: string;

    /**
     * @description
     * Whether the variant is on sale in the Store. It is available there only if it is also enabled
     * globally (`ProductVariant.enabled`).
     *
     * @default ListingStatus.APPROVED
     */
    @Column('varchar', { length: 16, default: ListingStatus.APPROVED })
    status: ListingStatus;

    // TODO(v4-channels P6-1): custom fields declared on Listing itself (a Seller's own SKU, condition, lead time) share this embedded.
    /**
     * @description
     * The values of the ProductVariant's channel-scoped custom fields in this Store. Only present if
     * the ProductVariant has any. See {@link ChannelAssignment}.
     */
    customFields: Partial<CustomProductVariantFields>;
}

registerAssignmentEntity(Listing, {
    entity: () => ProductVariant,
    entityProperty: 'productVariant',
    tableName: 'listing',
    scope: 'store',
    rowFilter: { sellerId: null },
    listedWhen: {
        property: 'status',
        listed: ListingStatus.APPROVED,
        offSale: ListingStatus.PAUSED,
    },
    ownerVia: { entity: () => Product, idProperty: 'productId' },
});
