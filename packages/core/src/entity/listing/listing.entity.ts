import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

import { VendureEntity } from '../base/base.entity';
import { StoreAssignmentEntity } from '../channel-assignment/channel-assignment';
import { CustomListingFields, CustomProductVariantFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { ScopeKeyColumn } from '../owner/scope-key-column.decorator';
import { ProductVariant } from '../product-variant/product-variant.entity';
import { Product } from '../product/product.entity';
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
 * The shop's Listing also holds the values of the variant's Store-scoped custom fields in the
 * Store, in `customFields`.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@Entity()
@StoreAssignmentEntity({
    entity: () => ProductVariant,
    entityProperty: 'productVariant',
    storage: 'entity',
    rowFilter: { sellerId: null },
    listedWhen: {
        property: 'status',
        listed: ListingStatus.APPROVED,
        offSale: ListingStatus.PAUSED,
    },
    ownerVia: { entity: () => Product, idProperty: 'productId' },
})
@Index(['productVariantId', 'storeId', 'sellerScopeKey'], { unique: true })
@Index(['storeId', 'productVariantId'])
// For ChannelService.sellerSellsInStore(): Listing exists({ sellerId, storeId, status: APPROVED })
@Index(['sellerId', 'status', 'storeId'])
export class Listing extends VendureEntity {
    constructor(input?: DeepPartial<Listing>) {
        super(input);
    }

    @ManyToOne(type => ProductVariant, { onDelete: 'CASCADE' })
    productVariant: ProductVariant;

    @EntityId()
    productVariantId: ID;

    @ManyToOne(type => Store, { onDelete: 'CASCADE' })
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

    /**
     * @description
     * The Listing's own custom fields, declared as `customFields.Listing` in the config: the
     * details of an offer, such as a Seller's own SKU, condition or lead time. A shop Listing also
     * holds here the values of the ProductVariant's Store-scoped custom fields in this Store (see
     * {@link ChannelAssignment}). The names of the two can't overlap, which Vendure checks at
     * startup.
     */
    @Column(type => CustomListingFields)
    customFields: CustomListingFields & Partial<CustomProductVariantFields>;
}
