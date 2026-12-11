import { Injectable } from '@nestjs/common';
import { ID, Type } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';
import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { CacheKey } from '../../../common/constants';
import { UserInputError } from '../../../common/error/errors';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { ProductStore } from '../../../entity/channel-assignment/channel-assignment.entities';
import { Listing } from '../../../entity/listing/listing.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { ChannelService } from '../../services/channel.service';
import { ChannelAssignmentService } from '../channel-assignment/channel-assignment.service';
import { carriesCatalogPriceInStore } from '../price-list-resolver/carried-catalog-prices';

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
 * The entity types which can be enabled or disabled per Channel.
 *
 * @docsCategory service-helpers
 * @docsPage ChannelEnabledChecker
 * @since 4.0.0
 */
export type ChannelEnabledEntityType = Type<Product> | Type<ProductVariant>;

/**
 * @description
 * Decides whether a {@link Product} or {@link ProductVariant} is available in a Channel, from its
 * global `enabled` value and whether the Store of that Channel lists it (`ProductStore.enabled`, or
 * the status of the ProductVariant's {@link Listing}, exposed in the Admin API as `enabledInChannel`).
 *
 * The global value is a master switch: the entity is available in a Channel only if it is enabled
 * globally and enabled in that Channel. `enabledInChannel` is `undefined` if the entity is not
 * assigned to the Channel, in which case it is not available there either.
 *
 * This is the pure form of {@link ChannelEnabledChecker}, for code which already has both values,
 * such as search indexers.
 *
 * @docsCategory service-helpers
 * @docsPage ChannelEnabledChecker
 * @since 4.0.0
 */
export function isEnabledInChannel(enabled: boolean, enabledInChannel: boolean | undefined): boolean {
    return enabled && enabledInChannel === true;
}

/**
 * @description
 * The {@link ListQueryBuilder} filter which restricts a Product list to Products available in the
 * Channel the list is scoped to (see {@link isEnabledInChannel}). The list must be scoped to a
 * Channel (the `channelId` option of `ListQueryBuilder.build()`, as `ProductService.findAll()`
 * does): the ListQueryBuilder then resolves `enabledInChannel` against the `ProductStore` row
 * of that Channel. It is named `enabledInChannel` rather than `enabled` because `Product.enabled`
 * is the global value.
 *
 * @docsCategory service-helpers
 * @docsPage ChannelEnabledChecker
 * @since 4.0.0
 */
export interface EnabledInChannelFilter {
    enabled: { eq: true };
    enabledInChannel: { eq: true };
}

/**
 * @description
 * Returns the {@link EnabledInChannelFilter}, to be combined with any other filter of the list
 * with `_and`.
 *
 * @docsCategory service-helpers
 * @docsPage ChannelEnabledChecker
 * @since 4.0.0
 */
// TODO(v4-channels P1-2): leaves out a Product listed in a Store without a row; the Shop API products query uses the listed condition of ProductService.findAll instead.
export function enabledInChannelFilter(): EnabledInChannelFilter {
    return { enabled: { eq: true }, enabledInChannel: { eq: true } };
}

/**
 * @description
 * Checks and sets whether Products and ProductVariants are available in a Channel. A Product or
 * ProductVariant is available in a Channel only if it is enabled globally (`enabled`) *and*
 * enabled in that Channel (the `enabled` column of its {@link ProductStore} /
 * {@link Listing}, `enabledInChannel` in the Admin API). See
 * {@link isEnabledInChannel}.
 *
 * Use this helper rather than reading `enabled` directly when deciding what customers can see or
 * buy in a Channel.
 *
 * @example
 * ```ts
 * export class MyCustomService {
 *   constructor(private connection: TransactionalConnection,
 *               private channelEnabledChecker: ChannelEnabledChecker) {}
 *
 *   getAvailableVariants(ctx: RequestContext, productId: ID) {
 *     const qb = this.connection
 *       .getRepository(ctx, ProductVariant)
 *       .createQueryBuilder('variant')
 *       .where('variant.productId = :productId', { productId });
 *     this.channelEnabledChecker.applyToQuery(ctx, qb, ProductVariant);
 *     return qb.getMany();
 *   }
 * }
 * ```
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
@Injectable()
export class ChannelEnabledChecker {
    constructor(
        private channelAssignmentService: ChannelAssignmentService,
        private connection: TransactionalConnection,
        private requestContextCache: RequestContextCacheService,
        private channelService: ChannelService,
    ) {}

    /**
     * @description
     * Returns whether the entity is available in the active Channel: enabled globally, and listed
     * in the Store of the Channel, with or without a row there (see
     * `ChannelAssignmentService.storeCatalogCondition()`). A ProductVariant's row is its
     * {@link Listing}, which lists it when it is `APPROVED`. A ProductVariant must also have a price
     * in the Store, in any currency: an entry in an enabled {@link PriceList} of the Store or in a
     * global list. So an `ALL` Store sells a global variant without a Listing, at its global price
     * until the Store sets its own. A ProductVariant object which the {@link ProductPriceApplicator}
     * has already priced in the Store needs no price lookup. The row lookups of calls made in the
     * same tick are batched into one query per entity type, and so are the price lookups and the
     * lookups of the entities without a row.
     */
    async isEnabled(
        ctx: RequestContext,
        entityType: ChannelEnabledEntityType,
        entity: { id: ID; enabled: boolean },
    ): Promise<boolean> {
        if (!entity.enabled) {
            return false;
        }
        if (entityType === ProductVariant && !(await this.hasPriceInStore(ctx, entity))) {
            return false;
        }
        const assignment = await this.channelAssignmentService.getAssignment<ProductStore | Listing>(
            ctx,
            entityType,
            entity,
            ctx.storeId,
        );
        if (assignment) {
            const { listedWhen } = this.channelAssignmentService.getMetadataOrThrow(entityType);
            return isEnabledInChannel(
                entity.enabled,
                (assignment as any)[listedWhen.property] === listedWhen.listed,
            );
        }
        // A Product or ProductVariant can be listed in a Store without a row there
        return entity.enabled && (await this.isListedWithoutRow(ctx, entityType, entity.id));
    }

    /**
     * @description
     * Returns whether the Shop API catalog shows the entity in the active Channel: the shop sells
     * it, as {@link ChannelEnabledChecker.isEnabled} checks, or a Seller has an `APPROVED`
     * {@link Listing} of it in the Store (of the ProductVariant, or of a variant of the Product).
     * The entity must be enabled globally. Whether the shop's own offer is on sale is
     * `isEnabled()`.
     *
     * @since 4.0.0
     */
    async isOffered(
        ctx: RequestContext,
        entityType: ChannelEnabledEntityType,
        entity: { id: ID; enabled: boolean },
    ): Promise<boolean> {
        if (await this.isEnabled(ctx, entityType, entity)) {
            return true;
        }
        if (!entity.enabled) {
            return false;
        }
        const sellerOffered = await this.channelAssignmentService.getIdsListedInStore(
            ctx,
            entityType,
            [entity.id],
            ctx.storeId,
            'sellerOffered',
        );
        return sellerOffered.has(String(entity.id));
    }

    // Batched as hasPriceInStore() is: a global catalog in an ALL Store has no rows, so this is
    // the usual path for a list of entities.
    private isListedWithoutRow(
        ctx: RequestContext,
        entityType: ChannelEnabledEntityType,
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
                            const listed = await this.channelAssignmentService.getIdsListedInStore(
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
     * Restricts the query to entities which are available in the active Channel: enabled globally,
     * and listed in the Store of the Channel, with or without a row there (see
     * `ChannelAssignmentService.storeCatalogCondition()`). A ProductVariant must also have a price
     * in the Channel. No separate join on `channels` is needed. `alias` is the alias of the Product
     * or ProductVariant in the query, and defaults to the query's main alias.
     *
     * It also applies the gates of the request's Market and SalesChannel (see
     * `applyCatalogGatesToQuery()`), so the query returns what the Shop API shows.
     */
    async applyToQuery<T extends ObjectLiteral>(
        ctx: RequestContext,
        qb: SelectQueryBuilder<T>,
        entityType: ChannelEnabledEntityType,
        alias: string = qb.alias,
    ): Promise<void> {
        this.applyListedInStore(ctx, qb, entityType, alias);
        await this.applyCatalogGatesToQuery(ctx, qb, entityType, alias);
    }

    // Enabled, and offered in the Store: by the shop, which must also have a price for a
    // ProductVariant there, or by a Seller's APPROVED Listing, with the Seller's price for a
    // ProductVariant
    private applyListedInStore(
        ctx: RequestContext,
        qb: SelectQueryBuilder<any>,
        entityType: ChannelEnabledEntityType,
        alias: string,
    ): void {
        const condition = (kind: 'listed' | 'offered') =>
            this.channelAssignmentService.storeCatalogConditionOrThrow(
                qb,
                entityType,
                alias,
                ctx.storeId,
                kind,
                ctx,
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
     * SalesChannel: a ProductVariant which the Market does not exclude and the SalesChannel's
     * assortment offers, or a Product with at least one such variant which is also enabled,
     * listed and priced in the Store, as `applyToQuery()` requires of a variant. Adds nothing when neither
     * can hide anything, as with a Market with no exclusions and an `ALL_EXCEPT` SalesChannel with
     * an empty list. The Shop API catalog reads, their counts and `getCatalogGateReason()` use the
     * same SQL, so they agree.
     *
     * @since 4.0.0
     */
    async applyCatalogGatesToQuery<T extends ObjectLiteral>(
        ctx: RequestContext,
        qb: SelectQueryBuilder<T>,
        entityType: ChannelEnabledEntityType,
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
     * neither does: `MARKET_EXCLUDED` when the Market excludes the variant or its Product, and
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
                            const [excluded, notOffered] = await Promise.all([
                                this.getIdsFailingGate(ctx, gates, ids, 'MARKET_EXCLUDED'),
                                this.getIdsFailingGate(ctx, gates, ids, 'NOT_IN_SALES_CHANNEL'),
                            ]);
                            return ids.map(id =>
                                excluded.has(String(id))
                                    ? 'MARKET_EXCLUDED'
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
        entityType: ChannelEnabledEntityType,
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

    // Once for each request: whether the Market has exclusions, and whether the SalesChannel's
    // assortment can hide anything. ChannelService caches both across requests.
    private getCatalogGates(ctx: RequestContext): Promise<CatalogGates> {
        return this.requestContextCache.get(ctx, CacheKey.CatalogGates, () =>
            findCatalogGates(
                this.connection.getRepository(ctx, ProductVariant).manager,
                ctx,
                (owner, ownerId) => this.channelService.hasCatalogLinks(ctx, owner, ownerId),
            ),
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
                            const priced = await getIdsPricedInStore(this.connection, ctx, ids, ctx.storeId);
                            return ids.map(id => priced.has(String(id)));
                        },
                        { cache: false },
                    ),
            )
            .load(variant.id);
    }

    /**
     * @description
     * Sets whether the entities are enabled in the Store of the given Channel (defaults to the active
     * Store) from the `enabledInChannel` field of a create, update or assign-to-channel input: a
     * Product's `ProductStore.enabled`, or a ProductVariant's {@link Listing} status (`APPROVED` or
     * `PAUSED`). Does nothing if the field is omitted. The entities must be members of the Store. A
     * member without a row gets one.
     *
     * The shop never sells a Product a Seller owns: only its Seller's offers do (RFC 6.4). So such a
     * Product, or a variant of it, can't be enabled in a Store.
     */
    async updateEnabledInChannel(
        ctx: RequestContext,
        entityType: ChannelEnabledEntityType,
        entityIds: ID | ID[],
        input: { enabledInChannel?: boolean | null },
        // TODO(v4-channels P11-2): the target is given as a Channel id, which is also the id of its Store while Channel exists.
        channelId?: ID,
    ): Promise<void> {
        if (input.enabledInChannel == null) {
            return;
        }
        // Read after the check, so an update which sets no flag needs no Store, as in a Seller context
        const targetId = channelId ?? ctx.storeId;
        const ids = Array.isArray(entityIds) ? entityIds : [entityIds];
        if (input.enabledInChannel && (await this.hasSellerOwned(ctx, entityType, ids))) {
            throw new UserInputError('error.seller-product-not-sold-by-shop');
        }
        const { property, listed, offSale } =
            this.channelAssignmentService.getMetadataOrThrow(entityType).listedWhen;
        await this.channelAssignmentService.update<ProductStore | Listing>(ctx, entityType, ids, [targetId], {
            [property]: input.enabledInChannel ? listed : offSale,
        });
    }

    /**
     * @description
     * Throws unless the shop may assign the Products, or the variants, to a Channel. The shop never
     * sells a Product a Seller owns, so it is not assigned to any Channel: that would write a price to
     * the Store's base list and a shop Listing. A Seller sells in a Store through its Listings, not
     * through a Channel, so this refuses every Channel, also one which the Seller is linked to.
     */
    async assertNotSellerOwned(
        ctx: RequestContext,
        entityType: ChannelEnabledEntityType,
        ids: ID[],
    ): Promise<void> {
        if (await this.hasSellerOwned(ctx, entityType, ids)) {
            throw new UserInputError('error.seller-owned-cannot-be-assigned-to-channel');
        }
    }

    private async hasSellerOwned(
        ctx: RequestContext,
        entityType: ChannelEnabledEntityType,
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
