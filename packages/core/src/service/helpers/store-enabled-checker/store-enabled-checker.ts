import { Injectable } from '@nestjs/common';
import { StoreListingStatus } from '@vendure/common/lib/generated-types';
import { ID, Type } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';
import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { CacheKey } from '../../../common/constants';
import { UserInputError } from '../../../common/error/errors';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Listing } from '../../../entity/listing/listing.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { ProductStore } from '../../../entity/store-assignment/store-assignment.entities';
import { carriesCatalogPriceInStore } from '../price-resolver/carried-catalog-prices';
import { StoreAssignmentService, storeListingStatusOf } from '../store-assignment/store-assignment.service';

import {
    CatalogGateReason,
    CatalogGates,
    catalogGateFailsCondition,
    catalogGatesAreOpen,
    findCatalogGates,
    productPassesCatalogGatesCondition,
    variantPassesCatalogGatesCondition,
} from './catalog-gates';
import {
    getIdsPricedInStore,
    pricedInStoreCondition,
    sellerPricedInStoreCondition,
} from './variant-price-rule';

/**
 * @description
 * The entity types which can be enabled or disabled per Store.
 *
 * @docsCategory service-helpers
 * @docsPage StoreEnabledChecker
 * @since 4.0.0
 */
export type StoreEnabledEntityType = Type<Product> | Type<ProductVariant>;

/**
 * @description
 * Decides whether a {@link Product} or {@link ProductVariant} is available in a Store, from its
 * global `enabled` value and whether that Store lists it (`ProductStore.enabled`, or
 * the status of the ProductVariant's {@link Listing}, exposed in the Admin API as
 * `storeListingStatus`).
 *
 * The global value is a master switch: the entity is available in a Store only if it is enabled
 * globally and listed in that Store. `listedInStore` is `undefined` if the entity is not a member
 * of the Store, in which case it is not available there either.
 *
 * This is the pure form of {@link StoreEnabledChecker}, for code which already has both values,
 * such as search indexers.
 *
 * @docsCategory service-helpers
 * @docsPage StoreEnabledChecker
 * @since 4.0.0
 */
export function isEnabledInStore(enabled: boolean, listedInStore: boolean | undefined): boolean {
    return enabled && listedInStore === true;
}

/**
 * @description
 * The {@link ListQueryBuilder} filter which restricts a Product list to Products available in the
 * Store the list is scoped to (see {@link isEnabledInStore}). The list must be scoped to a
 * Store (the `storeId` option of `ListQueryBuilder.build()`, as `ProductService.findAll()`
 * does): the ListQueryBuilder then resolves `storeListingStatus` against the `ProductStore` row
 * of that Store.
 *
 * A Product which the Store lists without a row, such as a global Product in a Store whose
 * `globalCatalog` is `ALL_EXCEPT`, is `LISTED` in the Store.
 *
 * The filter checks the shop's own offer only. The Shop API catalog also shows a Product which
 * only a Seller sells in the Store (see {@link StoreEnabledChecker.isOffered}), so a list of what
 * customers see uses the Shop API's `enabled` filter and the `offered` catalog condition instead.
 *
 * @docsCategory service-helpers
 * @docsPage StoreEnabledChecker
 * @since 4.0.0
 */
export interface EnabledInStoreFilter {
    enabled: { eq: true };
    storeListingStatus: { eq: StoreListingStatus.LISTED };
}

/**
 * @description
 * Returns the {@link EnabledInStoreFilter}, to be combined with any other filter of the list
 * with `_and`.
 *
 * @docsCategory service-helpers
 * @docsPage StoreEnabledChecker
 * @since 4.0.0
 */
export function enabledInStoreFilter(): EnabledInStoreFilter {
    return { enabled: { eq: true }, storeListingStatus: { eq: StoreListingStatus.LISTED } };
}

/**
 * @description
 * Checks and sets whether Products and ProductVariants are available in a Store. A Product or
 * ProductVariant is available in a Store only if it is enabled globally (`enabled`) *and*
 * listed in that Store (the `enabled` column of its {@link ProductStore} /
 * {@link Listing}, `storeListingStatus` in the Admin API). See
 * {@link isEnabledInStore}.
 *
 * Use this helper rather than reading `enabled` directly when deciding what customers can see or
 * buy in a Store.
 *
 * @example
 * ```ts
 * export class MyCustomService {
 *   constructor(private connection: TransactionalConnection,
 *               private storeEnabledChecker: StoreEnabledChecker) {}
 *
 *   getAvailableVariants(ctx: RequestContext, productId: ID) {
 *     const qb = this.connection
 *       .getRepository(ctx, ProductVariant)
 *       .createQueryBuilder('variant')
 *       .where('variant.productId = :productId', { productId });
 *     this.storeEnabledChecker.applyToQuery(ctx, qb, ProductVariant);
 *     return qb.getMany();
 *   }
 * }
 * ```
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
@Injectable()
export class StoreEnabledChecker {
    constructor(
        private storeAssignmentService: StoreAssignmentService,
        private connection: TransactionalConnection,
        private requestContextCache: RequestContextCacheService,
    ) {}

    /**
     * @description
     * Returns whether the entity is available in the active Store: enabled globally, and listed
     * in the Store, with or without a row there (see
     * `StoreAssignmentService.storeCatalogCondition()`). A ProductVariant's row is its
     * {@link Listing}, which lists it when it is `LISTED`. A ProductVariant must also have a price
     * in the Store, in any currency: an entry in an enabled {@link PriceList} of the Store or in a
     * global list. So an `ALL_EXCEPT` Store sells a global variant without a Listing, at its global price
     * until the Store sets its own. A ProductVariant object which the {@link ProductPriceApplicator}
     * has already priced in the Store needs no price lookup. The row lookups of calls made in the
     * same tick are batched into one query per entity type, and so are the price lookups and the
     * lookups of the entities without a row.
     */
    async isEnabled(
        ctx: RequestContext,
        entityType: StoreEnabledEntityType,
        entity: { id: ID; enabled: boolean },
    ): Promise<boolean> {
        if (!entity.enabled) {
            return false;
        }
        if (entityType === ProductVariant && !(await this.hasPriceInStore(ctx, entity))) {
            return false;
        }
        const assignment = await this.storeAssignmentService.getAssignment<ProductStore | Listing>(
            ctx,
            entityType,
            entity,
            ctx.storeId,
        );
        if (assignment) {
            const { property, listed } =
                this.storeAssignmentService.getMetadataOrThrow(entityType).listedWhen;
            return isEnabledInStore(
                entity.enabled,
                storeListingStatusOf((assignment as any)[property], listed) === StoreListingStatus.LISTED,
            );
        }
        // A Product or ProductVariant can be listed in a Store without a row there
        return entity.enabled && (await this.isListedWithoutRow(ctx, entityType, entity.id));
    }

    /**
     * @description
     * Returns whether the Shop API catalog shows the entity in the active Store: the shop sells
     * it, as {@link StoreEnabledChecker.isEnabled} checks, or a Seller has a `LISTED`
     * {@link Listing} of it in the Store (of the ProductVariant, or of a variant of the Product).
     * The entity must be enabled globally. Whether the shop's own offer is on sale is
     * `isEnabled()`.
     *
     * @since 4.0.0
     */
    async isOffered(
        ctx: RequestContext,
        entityType: StoreEnabledEntityType,
        entity: { id: ID; enabled: boolean },
    ): Promise<boolean> {
        if (await this.isEnabled(ctx, entityType, entity)) {
            return true;
        }
        if (!entity.enabled) {
            return false;
        }
        const sellerOffered = await this.storeAssignmentService.getIdsListedInStore(
            ctx,
            entityType,
            [entity.id],
            ctx.storeId,
            'sellerOffered',
        );
        return sellerOffered.has(String(entity.id));
    }

    // Batched as hasPriceInStore() is: a global catalog in an ALL_EXCEPT Store has no rows, so this is
    // the usual path for a list of entities.
    private isListedWithoutRow(
        ctx: RequestContext,
        entityType: StoreEnabledEntityType,
        id: ID,
    ): Promise<boolean> {
        const storeId = ctx.storeId;
        return this.requestContextCache
            .get(
                ctx,
                CacheKey.ListedWithoutRowLoader(entityType.name, storeId),
                () =>
                    new DataLoader<ID, boolean, string>(
                        async ids => {
                            const listed = await this.storeAssignmentService.getIdsListedInStore(
                                ctx,
                                entityType,
                                [...ids],
                                storeId,
                            );
                            return ids.map(entityId => listed.has(String(entityId)));
                        },
                        { cache: false },
                    ),
            )
            .load(id);
    }

    /**
     * @description
     * Restricts the query to entities which are available in the active Store: enabled globally,
     * and listed in the Store, with or without a row there (see
     * `StoreAssignmentService.storeCatalogCondition()`). A ProductVariant must also have a price
     * in the Store. No separate join on `channels` is needed. `alias` is the alias of the Product
     * or ProductVariant in the query, and defaults to the query's main alias.
     *
     * It also applies the gates of the request's Market and SalesChannel (see
     * `applyCatalogGatesToQuery()`), so the query returns what the Shop API shows.
     */
    async applyToQuery<T extends ObjectLiteral>(
        ctx: RequestContext,
        qb: SelectQueryBuilder<T>,
        entityType: StoreEnabledEntityType,
        alias: string = qb.alias,
    ): Promise<void> {
        this.applyListedInStore(ctx, qb, entityType, alias);
        await this.applyCatalogGatesToQuery(ctx, qb, entityType, alias);
    }

    // Enabled, and offered in the Store: by the shop, which must also have a price for a
    // ProductVariant there, or by a Seller's LISTED Listing, with the Seller's price for a
    // ProductVariant
    private applyListedInStore(
        ctx: RequestContext,
        qb: SelectQueryBuilder<any>,
        entityType: StoreEnabledEntityType,
        alias: string,
    ): void {
        const condition = (kind: 'listed' | 'offered') =>
            this.storeAssignmentService.storeCatalogConditionOrThrow(
                ctx,
                qb,
                entityType,
                alias,
                ctx.storeId,
                kind,
            );
        const offered =
            entityType === ProductVariant
                ? `((${condition('listed')} AND ${pricedInStoreCondition(qb, alias, ctx.storeId)}) OR ` +
                  `${sellerPricedInStoreCondition(qb, alias, ctx.storeId)})`
                : condition('offered');
        const param = `${alias}__enabledInStore`;
        qb.andWhere(`(${alias}.enabled = :${param} AND ${offered})`, { [param]: true });
    }

    /**
     * @description
     * Restricts the query to entities which pass the gates of the request's Market and
     * SalesChannel: a ProductVariant which is in the Market's assortment and which the SalesChannel's
     * assortment offers, or a Product with at least one such variant which is also enabled,
     * listed and priced in the Store, as `applyToQuery()` requires of a variant. Adds nothing when neither
     * can hide anything, as with a Market with an empty assortment list and an `ALL_EXCEPT` SalesChannel with
     * an empty list. The Shop API catalog reads, their counts and `getCatalogGateReason()` use the
     * same SQL, so they agree.
     *
     * @since 4.0.0
     */
    async applyCatalogGatesToQuery<T extends ObjectLiteral>(
        ctx: RequestContext,
        qb: SelectQueryBuilder<T>,
        entityType: StoreEnabledEntityType,
        alias: string = qb.alias,
    ): Promise<void> {
        const gates = await this.getCatalogGates(ctx);
        const condition =
            entityType === ProductVariant
                ? variantPassesCatalogGatesCondition(qb, gates, alias)
                : productPassesCatalogGatesCondition(qb, gates, alias, (sub, variantAlias) =>
                      this.applyListedInStore(ctx, sub, ProductVariant, variantAlias),
                  );
        if (condition) {
            qb.andWhere(condition);
        }
    }

    /**
     * @description
     * Returns why the request's Market or SalesChannel hides the ProductVariant, or undefined if
     * neither does: `NOT_IN_MARKET` when the variant or its Product is not in the Market's assortment, and
     * `NOT_IN_SALES_CHANNEL` when the SalesChannel's assortment does not offer it. The Market is
     * checked first. The checks of one tick are batched into one query for each gate.
     *
     * @since 4.0.0
     */
    async getCatalogGateReason(
        ctx: RequestContext,
        variant: { id: ID },
    ): Promise<CatalogGateReason | undefined> {
        const gates = await this.getCatalogGates(ctx);
        if (catalogGatesAreOpen(gates)) {
            return;
        }
        return this.requestContextCache
            .get(
                ctx,
                CacheKey.CatalogGateReasonLoader,
                () =>
                    new DataLoader<ID, CatalogGateReason | undefined, string>(
                        async ids => {
                            const [notInMarket, notOffered] = await Promise.all([
                                this.getIdsFailingGate(ctx, gates, ids, 'NOT_IN_MARKET'),
                                this.getIdsFailingGate(ctx, gates, ids, 'NOT_IN_SALES_CHANNEL'),
                            ]);
                            return ids.map(id =>
                                notInMarket.has(String(id))
                                    ? 'NOT_IN_MARKET'
                                    : notOffered.has(String(id))
                                      ? 'NOT_IN_SALES_CHANNEL'
                                      : undefined,
                            );
                        },
                        { cache: false },
                    ),
            )
            .load(variant.id);
    }

    /**
     * @description
     * Returns whether the Product or ProductVariant passes the gates of the request's Market and
     * SalesChannel, as `applyCatalogGatesToQuery()` decides. A Product passes when one of its
     * variants does.
     *
     * @since 4.0.0
     */
    async passesCatalogGates(
        ctx: RequestContext,
        entityType: StoreEnabledEntityType,
        id: ID,
    ): Promise<boolean> {
        const gates = await this.getCatalogGates(ctx);
        if (catalogGatesAreOpen(gates)) {
            return true;
        }
        const qb = this.connection
            .getRepository(ctx, entityType)
            .createQueryBuilder('entity')
            .select('entity.id')
            .where('entity.id = :id', { id });
        await this.applyCatalogGatesToQuery(ctx, qb, entityType, 'entity');
        return (await qb.getCount()) > 0;
    }

    private async getIdsFailingGate(
        ctx: RequestContext,
        gates: CatalogGates,
        ids: readonly ID[],
        reason: CatalogGateReason,
    ): Promise<Set<string>> {
        const qb = this.connection
            .getRepository(ctx, ProductVariant)
            .createQueryBuilder('variant')
            .select('variant.id', 'id')
            .where('variant.id IN (:...ids)', { ids });
        const fails = catalogGateFailsCondition(qb, gates, 'variant', reason);
        if (!fails) {
            return new Set();
        }
        const rows: Array<{ id: ID }> = await qb.andWhere(fails).getRawMany();
        return new Set(rows.map(row => String(row.id)));
    }

    // Once for each request: whether the Market has an assortment list, and whether the SalesChannel's
    // assortment can hide anything. Not cached across requests, so that a list changed on another
    // server instance applies to the next request on every instance.
    private getCatalogGates(ctx: RequestContext): Promise<CatalogGates> {
        return this.requestContextCache.get(ctx, CacheKey.CatalogGates, () =>
            findCatalogGates(this.connection.getRepository(ctx, ProductVariant).manager, ctx),
        );
    }

    // A variant object priced in the Store already shows that it has a price there. Otherwise the
    // checks of one tick are batched into one query. Nothing is cached, so a price added later in
    // the request is seen.
    private async hasPriceInStore(ctx: RequestContext, variant: { id: ID }): Promise<boolean> {
        if (carriesCatalogPriceInStore(variant, ctx.storeId)) {
            return true;
        }
        return this.requestContextCache
            .get(
                ctx,
                CacheKey.VariantPricedInStoreLoader(ctx.storeId),
                () =>
                    new DataLoader<ID, boolean, string>(
                        async ids => {
                            const priced = await getIdsPricedInStore(ctx, this.connection, ids, ctx.storeId);
                            return ids.map(id => priced.has(String(id)));
                        },
                        { cache: false },
                    ),
            )
            .load(variant.id);
    }

    /**
     * @description
     * Lists or pauses the entities in the given Store (defaults to the active Store): sets a
     * Product's `ProductStore.enabled`, or the status of a ProductVariant's {@link Listing}. Does
     * nothing if `status` is omitted. The entities must be members of the Store. A member without a
     * row gets one.
     *
     * The shop never sells a Product a Seller owns: only its Seller's offers do (RFC 6.4). So such a
     * Product, or a variant of it, can't be listed in a Store.
     */
    async updateStoreListingStatus(
        ctx: RequestContext,
        entityType: StoreEnabledEntityType,
        entityIds: ID | ID[],
        status: StoreListingStatus.LISTED | StoreListingStatus.PAUSED | null | undefined,
        // The context's Store by default
        storeId?: ID,
    ): Promise<void> {
        if (status == null) {
            return;
        }
        const listedInStore = status === StoreListingStatus.LISTED;
        // Read after the check, so an update which sets no flag needs no Store, as in a Seller context
        const targetId = storeId ?? ctx.storeId;
        const ids = Array.isArray(entityIds) ? entityIds : [entityIds];
        if (listedInStore && (await this.hasSellerOwned(ctx, entityType, ids))) {
            throw new UserInputError('error.seller-product-not-sold-by-shop');
        }
        const { property, listed, offSale } =
            this.storeAssignmentService.getMetadataOrThrow(entityType).listedWhen;
        await this.storeAssignmentService.update<ProductStore | Listing>(ctx, entityType, ids, [targetId], {
            [property]: listedInStore ? listed : offSale,
        });
    }

    /**
     * @description
     * Throws unless the shop may assign the Products, or the variants, to a Store. The shop never
     * sells a Product a Seller owns, so it is not assigned to any Store: that would write a price to
     * the Store's base list and a shop Listing. A Seller sells in a Store through its Listings, not
     * through a Store, so this refuses every Store, also one which the Seller is linked to.
     */
    async assertNotSellerOwned(
        ctx: RequestContext,
        entityType: StoreEnabledEntityType,
        ids: ID[],
    ): Promise<void> {
        if (await this.hasSellerOwned(ctx, entityType, ids)) {
            throw new UserInputError('error.seller-owned-cannot-be-added-to-store');
        }
    }

    private async hasSellerOwned(
        ctx: RequestContext,
        entityType: StoreEnabledEntityType,
        ids: ID[],
    ): Promise<boolean> {
        if (!ids.length) {
            return false;
        }
        const qb = this.connection.getRepository(ctx, Product).createQueryBuilder('product');
        if (entityType === ProductVariant) {
            qb.innerJoin(ProductVariant, 'variant', 'variant.productId = product.id').where(
                'variant.id IN (:...ids)',
                { ids },
            );
        } else {
            qb.where('product.id IN (:...ids)', { ids });
        }
        return qb.andWhere('product.ownerSellerId IS NOT NULL').getExists();
    }
}
