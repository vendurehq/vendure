import { Injectable } from '@nestjs/common';
import {
    CreateListingInput,
    DeletionResponse,
    DeletionResult,
    ListingStatus,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { EntityNotFoundError, ForbiddenError, UserInputError } from '../../common/error/errors';
import { ListQueryOptions } from '../../common/types/common-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { getStoreIdsOfSeller } from '../../connection/scope/seller-store-ids';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Listing } from '../../entity/listing/listing.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { ProductTranslation } from '../../entity/product/product-translation.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { Store } from '../../entity/store/store.entity';
import { EventBus } from '../../event-bus/event-bus';
import { ListingEvent, ListingStatusChange } from '../../event-bus/events/listing-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { resolveStoreOfInput } from '../helpers/scope/store-of-input';
import {
    canCreateSellerListing,
    canDeleteListing,
    canSetListingStatus,
    getReadableListingFilter,
} from '../helpers/seller-access/seller-access';
import { SlugValidator } from '../helpers/slug-validator/slug-validator';

/**
 * @description
 * Contains methods relating to {@link Listing} entities: the offers of Sellers on ProductVariants,
 * per Store.
 *
 * A Seller sells a variant in a Store when it has a Listing there. Its Listing is created as
 * `PENDING`, and the Store approves it (`ApproveListing`). Once approved, it can be paused and put
 * back on sale (`UpdateListing`), and it can be deleted (`DeleteListing`). A Seller in two Stores has a Listing in each, approved in each
 * on its own. A marketplace plugin applies its own approval policy by setting the status.
 *
 * The shop's own Listing of a variant is written with `setProductVariantsStoreListing`
 * (`StoreListingService`), and not through this service.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
export class ListingService {
    constructor(
        private connection: TransactionalConnection,
        private listQueryBuilder: ListQueryBuilder,
        private eventBus: EventBus,
        private customFieldRelationService: CustomFieldRelationService,
        private requestContextCache: RequestContextCacheService,
        private slugValidator: SlugValidator,
        private configService: ConfigService,
    ) {}

    /**
     * @description
     * Returns the Listing rows which the context reads: those of its Store, or of every Store in a
     * global context. A Store lists some variants without a row (see {@link Listing}), so this is
     * not a list of everything a Store sells.
     */
    findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<Listing>,
        relations?: RelationPaths<Listing>,
    ): Promise<PaginatedList<Listing>> {
        return this.listQueryBuilder
            .build(Listing, options, {
                ctx,
                relations: relations ?? [],
                where: getReadableListingFilter(ctx),
            })
            .getManyAndCount()
            .then(([items, totalItems]) => ({ items, totalItems }));
    }

    /**
     * @description
     * Returns the Listing, if the context reads it.
     */
    async findOne(ctx: RequestContext, id: ID): Promise<Listing | undefined> {
        const listing = await this.connection.getRepository(ctx, Listing).findOne({
            where: { id, ...getReadableListingFilter(ctx) },
        });
        return listing ?? undefined;
    }

    /**
     * @description
     * Returns the Stores in which the context can create Listings: its own Store, or every Store in
     * a Seller context without a Store and in a global context.
     */
    getStoresForNewListings(ctx: RequestContext): Promise<Store[]> {
        const where = ctx.store ? { id: ctx.store.id } : {};
        return this.connection.getRepository(ctx, Store).find({ where, order: { id: 'ASC' } });
    }

    /**
     * @description
     * Creates the Listing of a Seller for a ProductVariant in a Store, with the status which the
     * {@link ListingApprovalStrategy} gives it: `PENDING` by default. The Store defaults to the
     * context's Store. A Store context creates Listings in its own Store only, and a Listing of a
     * Seller is unique per variant and Store.
     *
     * The variant's Product must be global, owned by the Store, or owned by the Seller: a Seller
     * never sells another Seller's Product.
     */
    async create(ctx: RequestContext, input: CreateListingInput): Promise<Listing> {
        if (ctx.isSellerContext && !idsAreEqual(ctx.sellerId, input.sellerId)) {
            throw new ForbiddenError();
        }
        const storeId =
            ctx.isSellerContext && !ctx.store
                ? await this.resolveStoreForSeller(ctx, input.storeId)
                : await resolveStoreOfInput(
                      ctx,
                      this.connection,
                      input.storeId,
                      'error.listing-store-required',
                  );
        const seller = await this.connection.getEntityOrThrow(ctx, Seller, input.sellerId);
        if (!canCreateSellerListing(ctx, { storeId, sellerId: seller.id })) {
            throw new ForbiddenError();
        }
        const variant = await this.connection.getRepository(ctx, ProductVariant).findOne({
            where: { id: input.productVariantId },
            relations: { product: true },
            loadEagerRelations: false,
        });
        if (!variant || variant.deletedAt != null || variant.product?.deletedAt != null) {
            throw new EntityNotFoundError('ProductVariant', input.productVariantId);
        }
        const { ownerStoreId, ownerSellerId } = variant.product;
        const ownerAllowed =
            ownerSellerId != null
                ? idsAreEqual(ownerSellerId, seller.id)
                : ownerStoreId == null || (!ctx.isSellerContext && idsAreEqual(ownerStoreId, storeId));
        if (!ownerAllowed) {
            throw new UserInputError('error.listing-variant-not-allowed', {
                productVariantId: variant.id,
            });
        }
        const repository = this.connection.getRepository(ctx, Listing);
        const existing = await repository.exists({
            where: { productVariantId: variant.id, storeId, sellerId: seller.id },
        });
        if (existing) {
            throw new UserInputError('error.listing-already-exists', { productVariantId: variant.id });
        }
        const { listingApprovalStrategy } = this.configService.catalogOptions;
        const status = await listingApprovalStrategy.getInitialStatus(ctx, {
            productVariant: variant,
            storeId,
            seller,
        });
        if (status === ListingStatus.LISTED) {
            await this.assertCanBeApproved(ctx, variant, storeId);
        }
        const saved = await repository.save(
            new Listing({
                productVariantId: variant.id,
                storeId,
                sellerId: seller.id,
                status,
                customFields: input.customFields ?? {},
            }),
        );
        await this.customFieldRelationService.updateRelations(ctx, Listing, input, saved);
        await this.publish(ctx, saved, variant, seller, { before: null, after: status }, input);
        return assertFound(this.findOne(ctx, saved.id));
    }

    /**
     * @description
     * Sets the status of a Seller's Listing. Approving it (from `PENDING`), and any other change to
     * or from `PENDING`, needs `ApproveListing` in its Store. Pausing a LISTED Listing and putting
     * it back on sale needs `UpdateListing`. The shop's own Listing is set with
     * `setProductVariantsStoreListing` instead.
     *
     * Approving is refused when the variant's Product is not yet in the Store and one of its slugs
     * is taken there (`error.slug-conflict-in-store`).
     *
     * Approving is not refused when a Promotion of the Seller shares a coupon code with one of the
     * Store's: the store check warns of it (`store.seller-coupon-code-clash`), and the
     * Store's enabled Promotion wins the code.
     */
    async setStatus(ctx: RequestContext, id: ID, status: ListingStatus): Promise<Listing> {
        const listing = await this.findOne(ctx, id);
        if (!listing) {
            throw new EntityNotFoundError('Listing', id);
        }
        if (listing.sellerId == null) {
            throw new UserInputError('error.listing-shop-status');
        }
        if (!canSetListingStatus(ctx, listing, status)) {
            throw new ForbiddenError();
        }
        const before = listing.status;
        const [variant, seller] = await Promise.all([
            this.connection.getEntityOrThrow(ctx, ProductVariant, listing.productVariantId, {
                includeSoftDeleted: true,
            }),
            this.connection.getEntityOrThrow(ctx, Seller, listing.sellerId),
        ]);
        if (before !== status) {
            if (status === ListingStatus.LISTED) {
                await this.assertCanBeApproved(ctx, variant, listing.storeId);
            }
            listing.status = status;
            await this.connection.getRepository(ctx, Listing).save(listing, { reload: false });
        }
        await this.publish(ctx, listing, variant, seller, { before, after: status }, id);
        return assertFound(this.findOne(ctx, listing.id));
    }

    /**
     * @description
     * Deletes a Seller's Listing, which takes the Seller's offer out of the Store. It needs
     * `DeleteListing`: a Store context in its own Store, and a Seller context for its own Listings.
     * The shop's own Listing is not deleted (`NOT_DELETED`): it is set with
     * `setProductVariantsStoreListing` instead.
     *
     * @since 4.0.0
     */
    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const listing = await this.findOne(ctx, id);
        if (!listing) {
            throw new EntityNotFoundError('Listing', id);
        }
        if (listing.sellerId == null) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.cannot-delete-shop-listing'),
            };
        }
        if (!canDeleteListing(ctx, listing)) {
            throw new ForbiddenError();
        }
        const [variant, seller] = await Promise.all([
            this.connection.getEntityOrThrow(ctx, ProductVariant, listing.productVariantId, {
                includeSoftDeleted: true,
            }),
            this.connection.getEntityOrThrow(ctx, Seller, listing.sellerId),
        ]);
        const deleted = new Listing(listing);
        await this.connection.getRepository(ctx, Listing).remove(listing);
        await this.publish(ctx, deleted, variant, seller, { before: deleted.status, after: null }, id);
        return { result: DeletionResult.DELETED };
    }

    /**
     * @description
     * Returns the ids of the Stores in which the Seller has at least one `LISTED` Listing: the
     * Stores the Seller sells in. Cached for the request.
     */
    getStoreIdsOfSeller(ctx: RequestContext, sellerId: ID): Promise<ID[]> {
        return getStoreIdsOfSeller(ctx, this.connection, this.requestContextCache, sellerId);
    }

    /**
     * @description
     * Whether the Seller's offer of the ProductVariant is on sale in the Store: the Seller's Listing
     * of the variant there is `LISTED`. A customer buys that offer by passing the Seller's id when
     * adding the variant to an Order. Cached for the request.
     */
    isSellerOfferListed(
        ctx: RequestContext,
        offer: { productVariantId: ID; storeId: ID; sellerId: ID },
    ): Promise<boolean> {
        const { productVariantId, storeId, sellerId } = offer;
        return this.requestContextCache.get(
            ctx,
            `ListingService.sellerOffer:${String(productVariantId)}:${String(storeId)}:${String(sellerId)}`,
            () =>
                this.connection.getRepository(ctx, Listing).exists({
                    where: { productVariantId, storeId, sellerId, status: ListingStatus.LISTED },
                }),
        );
    }

    /** A Seller offers its products to any Store. With a single Store, it need not name it. */
    private async resolveStoreForSeller(ctx: RequestContext, storeId: ID | null | undefined): Promise<ID> {
        if (storeId != null) {
            return (await this.connection.getEntityOrThrow(ctx, Store, storeId)).id;
        }
        const stores = await this.getStoresForNewListings(ctx);
        if (stores.length !== 1) {
            throw new UserInputError('error.listing-store-required');
        }
        return stores[0].id;
    }

    /**
     * A LISTED Listing puts the variant's Product in the Store, so its slug must not clash with
     * one there.
     */
    private assertCanBeApproved(ctx: RequestContext, variant: ProductVariant, storeId: ID): Promise<void> {
        return this.slugValidator.assertNoConflictsInStore(
            ctx,
            ProductTranslation,
            [variant.productId],
            storeId,
        );
    }

    private async publish(
        ctx: RequestContext,
        listing: Listing,
        variant: ProductVariant,
        seller: Seller,
        status: ListingStatusChange,
        input: CreateListingInput | ID,
    ) {
        const store = await this.connection.getEntityOrThrow(ctx, Store, listing.storeId);
        await this.eventBus.publish(
            new ListingEvent(ctx, listing, variant, store, seller, status, false, input),
        );
    }
}
