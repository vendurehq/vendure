import { Injectable } from '@nestjs/common';
import { BuyerPrice } from '@vendure/common/lib/generated-shop-types';
import {
    CreateProductVariantInput,
    DeletionResponse,
    DeletionResult,
    ListingStatus,
    Permission,
    ProductVariantFilterParameter,
    StoreListingStatus,
    UpdateProductVariantInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { notNullOrUndefined } from '@vendure/common/lib/shared-utils';
import { unique } from '@vendure/common/lib/unique';
import DataLoader from 'dataloader';
import { Brackets, In, IsNull, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import {
    EntityNotFoundError,
    ForbiddenError,
    NotPurchasableCause,
    PurchasableStatus,
    UnpurchasableVariantError,
    UserInputError,
} from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import { roundMoney } from '../../common/round-money';
import { ListQueryOptions, PriceCalculationResult } from '../../common/types/common-types';
import { Translated } from '../../common/types/locale-types';
import { idsAreEqual } from '../../common/utils';
import { ProductVariantOffer } from '../../config/catalog/offer-selection-strategy';
import { Buyer } from '../../config/catalog/product-variant-buyer-price-strategy';
import { ConfigService } from '../../config/config.service';
import { readsSellerRowsOnly, restrictToSellerRows } from '../../connection/scope/seller-read-scope';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Order, OrderLine, ProductOptionGroup, StockLevel, StockLocation, TaxCategory } from '../../entity';
import { FacetValue } from '../../entity/facet-value/facet-value.entity';
import { Listing } from '../../entity/listing/listing.entity';
import { Market } from '../../entity/market/market.entity';
import { ProductOption } from '../../entity/product-option/product-option.entity';
import { ProductVariantTranslation } from '../../entity/product-variant/product-variant-translation.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { ProductTranslation } from '../../entity/product/product-translation.entity';
import { Product } from '../../entity/product/product.entity';
import { Store } from '../../entity/store/store.entity';
import { EventBus } from '../../event-bus/event-bus';
import { ListingEvent, ListingStatusChange } from '../../event-bus/events/listing-event';
import { ProductVariantEvent } from '../../event-bus/events/product-variant-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { OwnerAccessChecker } from '../helpers/owner-access-checker/owner-access-checker';
import { BasePrice, BasePriceService } from '../helpers/price-list/base-price.service';
import {
    PreviewTaxUnavailableError,
    PricePreviewContext,
    previewOverlayOf,
} from '../helpers/price-preview/preview-context';
import { priceScopeOf } from '../helpers/price-resolver/price-scope';
import { ProductPriceApplicator } from '../helpers/product-price-applicator/product-price-applicator';
import { RequestContextService } from '../helpers/request-context/request-context.service';
import { findInCatalogOfRead } from '../helpers/scope/owner-assignment';
import { getReadScope, getFacetValuesHiddenFromContext, isReadableOwned } from '../helpers/scope/owner-scope';
import { SlugValidator } from '../helpers/slug-validator/slug-validator';
import { StoreAssignmentService } from '../helpers/store-assignment/store-assignment.service';
import { StoreEnabledChecker } from '../helpers/store-enabled-checker/store-enabled-checker';
import { TranslatableSaver } from '../helpers/translatable-saver/translatable-saver';
import { TranslatorService } from '../helpers/translator/translator.service';
import { resolveOutOfStockThreshold } from '../helpers/utils/out-of-stock-threshold';
import { samplesEach } from '../helpers/utils/samples-each';

import { AssetService } from './asset.service';
import { BuyerIdentityService } from './buyer-identity.service';
import { BuyerVisibilityService } from './buyer-visibility.service';
import { FacetValueService } from './facet-value.service';
import { ListingService } from './listing.service';
import { RoleService } from './role.service';
import { StockLevelReadOptions, StockLevelService } from './stock-level.service';
import { StockLocationService } from './stock-location.service';
import { StockMovementService } from './stock-movement.service';
import { StockReservationService } from './stock-reservation.service';
import { StoreService } from './store.service';
import { TaxCategoryService } from './tax-category.service';

/**
 * @description
 * The options of `ProductVariantService.calculateBuyerPrice()`.
 *
 * @docsCategory services
 * @since 4.0.0
 */
export interface BuyerPriceOptions {
    /**
     * @description
     * A positive integer.
     *
     * @default 1
     */
    quantity?: number;
    /**
     * @description
     * The pricing data, for example the values that the storefront passes as OrderLine custom fields
     * to `addItemToOrder`. The strategy receives a copy.
     */
    data?: Record<string, unknown>;
    /**
     * @description
     * Who the price is for. Defaults to the Buyer of the active User, see
     * `BuyerIdentityService.forActiveUser()`.
     */
    buyer?: Buyer;
    /**
     * @description
     * The Seller whose offer the price is for, or `null`/omitted for the shop's own offer. The Seller
     * needs a `LISTED` Listing of the variant in the Store of the context.
     *
     * @since 4.0.0
     */
    sellerId?: ID | null;
}

/**
 * @description
 * The options of `ProductVariantService.calculateBuyerPriceForOrder()`.
 *
 * @docsCategory services
 * @since 4.0.0
 */
export interface BuyerPriceForOrderOptions {
    /**
     * @description
     * The quantity of the OrderLine.
     */
    quantity: number;
    /**
     * @description
     * The custom fields of the OrderLine. The strategy receives a shallow copy as the `data` argument.
     */
    orderLineCustomFields: { [key: string]: any };
    /**
     * @description
     * Who the price is for. Defaults to the Buyer of the Customer of the Order, see
     * `BuyerIdentityService.forCustomer()`. An {@link OrderItemPriceCalculationStrategy} can pass its
     * own Buyer, for example the Customer of a company for a shared cart.
     */
    buyer?: Buyer;
    /**
     * @description
     * The {@link Seller} of the OrderLine's offer, whose own lists price it. `null` or omitted is the
     * shop's own offer.
     *
     * @since 4.0.0
     */
    sellerId?: ID | null;
}

/**
 * @description
 * The result of `ProductVariantService.calculateBuyerPrice()`: the price for the GraphQL `BuyerPrice`
 * type, and the `metadata` of the {@link ProductVariantBuyerPriceStrategy} result.
 *
 * @docsCategory services
 * @since 4.0.0
 */
export type BuyerPriceResult = BuyerPrice & { metadata?: Record<string, unknown> };

/**
 * @description
 * Contains methods relating to {@link ProductVariant} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class ProductVariantService {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private taxCategoryService: TaxCategoryService,
        private facetValueService: FacetValueService,
        private assetService: AssetService,
        private translatableSaver: TranslatableSaver,
        private eventBus: EventBus,
        private listQueryBuilder: ListQueryBuilder,
        private stockMovementService: StockMovementService,
        private stockLevelService: StockLevelService,
        private storeService: StoreService,
        private roleService: RoleService,
        private customFieldRelationService: CustomFieldRelationService,
        private requestCache: RequestContextCacheService,
        private productPriceApplicator: ProductPriceApplicator,
        private translator: TranslatorService,
        private slugValidator: SlugValidator,
        private buyerIdentityService: BuyerIdentityService,
        private buyerVisibilityService: BuyerVisibilityService,
        private storeEnabledChecker: StoreEnabledChecker,
        private requestContextService: RequestContextService,
        private ownerAccessChecker: OwnerAccessChecker,
        private storeAssignmentService: StoreAssignmentService,
        private basePriceService: BasePriceService,
        private listingService: ListingService,
        private stockReservationService: StockReservationService,
        private stockLocationService: StockLocationService,
    ) {}

    async findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<ProductVariant>,
    ): Promise<PaginatedList<Translated<ProductVariant>>> {
        // No `channels`: it brings one row per Store with every variant. The list query builder
        // joins the active Store itself, and the `channels` field resolver loads its own.
        const { relations, customPropertyMap } = this.getListFilterMapping(options);
        return this.listQueryBuilder
            .build(ProductVariant, options, {
                relations: ['featuredAsset', 'taxCategory', ...relations],
                storeId: getReadScope(ctx).catalogStoreId,
                where: { deletedAt: IsNull() },
                ctx,
                customPropertyMap,
                // For the Admin API `storeListingStatus` field of each item
                loadStoreAssignment: ctx.apiType === 'admin',
            })
            .getManyAndCount()
            .then(async ([variants, totalItems]) => {
                const items = await this.applyPricesAndTranslateVariants(ctx, variants);
                return {
                    items,
                    totalItems,
                };
            });
    }

    findOne(
        ctx: RequestContext,
        productVariantId: ID,
        relations?: RelationPaths<ProductVariant>,
    ): Promise<Translated<ProductVariant> | undefined> {
        return findInCatalogOfRead(ctx, this.connection, ProductVariant, [productVariantId], {
            relations: [
                ...(relations || ['product', 'featuredAsset', 'product.featuredAsset']),
                'taxCategory',
            ],
            where: { deletedAt: IsNull() },
        }).then(async ([result]) => {
            if (result) {
                return this.translator.translate(await this.applyStorePriceAndTax(result, ctx), ctx, [
                    'product',
                ]);
            }
        });
    }

    /**
     * @description
     * Returns the enabled ProductVariants of which a Seller can create a Listing: those of the global
     * Products, those of the Products which the Seller owns, and in a Store context those of the
     * Products which the Store owns. A Seller context lists the variants which the Seller does not
     * own too, unlike `findAll()`.
     *
     * @since 4.0.0
     */
    async findOfferable(
        ctx: RequestContext,
        sellerId: ID | undefined,
        options?: ListQueryOptions<ProductVariant>,
    ): Promise<PaginatedList<Translated<ProductVariant>>> {
        const { relations, customPropertyMap } = this.getListFilterMapping(options);
        const qb = this.listQueryBuilder.build(ProductVariant, options, {
            relations: ['featuredAsset', 'taxCategory', ...relations],
            where: { deletedAt: IsNull(), enabled: true },
            ctx,
            customPropertyMap,
            ignoreSellerScope: true,
        });
        // The owners which ListingService.create() accepts
        const storeId = ctx.isSellerContext ? undefined : ctx.store?.id;
        qb.innerJoin(
            `${qb.alias}.product`,
            'offerable_product',
            'offerable_product.deletedAt IS NULL AND offerable_product.enabled = :offerableEnabled',
            { offerableEnabled: true },
        ).andWhere(
            new Brackets(owner => {
                owner.where(
                    'offerable_product.ownerSellerId IS NULL AND offerable_product.ownerStoreId IS NULL',
                );
                if (sellerId != null) {
                    owner.orWhere('offerable_product.ownerSellerId = :offerableSellerId', {
                        offerableSellerId: sellerId,
                    });
                }
                if (storeId != null) {
                    owner.orWhere('offerable_product.ownerStoreId = :offerableStoreId', {
                        offerableStoreId: storeId,
                    });
                }
            }),
        );
        const [variants, totalItems] = await qb.getManyAndCount();
        return { items: await this.applyPricesAndTranslateVariants(ctx, variants), totalItems };
    }

    /**
     * @description
     * Returns the translated variants with the given ids, with their price and tax applied, whether
     * or not a Listing puts them in the context's Store. It skips deleted variants. The caller
     * checks that the context may read them.
     *
     * @since 4.0.0
     */
    async findUnlistedByIds(ctx: RequestContext, ids: ID[]): Promise<Array<Translated<ProductVariant>>> {
        const raws = await this.connection.getRepository(ctx, ProductVariant).find({
            where: { id: In([...ids]), deletedAt: IsNull() },
            relations: {
                product: { featuredAsset: true },
                featuredAsset: true,
                taxCategory: true,
            },
        });
        return Promise.all(
            raws.map(async raw =>
                this.translator.translate(await this.applyStorePriceAndTax(raw, ctx), ctx, ['product']),
            ),
        );
    }

    findByIds(ctx: RequestContext, ids: ID[]): Promise<Array<Translated<ProductVariant>>> {
        return findInCatalogOfRead(ctx, this.connection, ProductVariant, ids, {
            relations: [
                'options',
                'facetValues',
                'facetValues.facet',
                'taxCategory',
                'assets',
                'featuredAsset',
            ],
        }).then(variants => this.applyPricesAndTranslateVariants(ctx, variants));
    }

    async getVariantsByProductId(
        ctx: RequestContext,
        productId: ID,
        options: ListQueryOptions<ProductVariant> = {},
        relations?: RelationPaths<ProductVariant>,
    ): Promise<PaginatedList<Translated<ProductVariant>>> {
        const qb = (await this.buildProductVariantsQuery(ctx, options, relations))
            // Not selected: the join is only here to constrain the query to one Product. Selecting
            // it would populate `productvariant.product` with a Product carrying none of its own
            // relations, which then takes precedence over the fully-loaded one when `product` is
            // among the requested relations.
            .innerJoin('productvariant.product', 'product', 'product.id = :productId', {
                productId,
            });

        return qb.getManyAndCount().then(async ([variants, totalItems]) => {
            const items = await this.applyPricesAndTranslateVariants(ctx, variants);
            return {
                items,
                totalItems,
            };
        });
    }

    /**
     * The same variants as `getVariantsByProductId()` without options, with calls made in the same
     * tick batched: one variant query and one price query for all of their Products, such as for
     * the `variants` of a page of Products.
     *
     * @internal
     */
    loadVariantsByProductId(
        ctx: RequestContext,
        productId: ID,
        relations?: RelationPaths<ProductVariant>,
    ): Promise<Array<Translated<ProductVariant>>> {
        // A RequestContext can be switched to another Store. Shop visibility is per Store,
        // SalesChannel and API type, and prices are per price scope
        const scope = priceScopeOf(ctx);
        const key = [
            ctx.store?.id ?? 'global',
            ctx.salesChannel?.id,
            ctx.isSellerContext ? `seller:${String(ctx.sellerId)}` : '',
            ctx.apiType,
            scope?.storeId,
            scope?.marketId,
            scope?.currencyCode,
            ctx.languageCode,
            ...(relations ?? ['*']).slice().sort((a, b) => a.localeCompare(b)),
        ];
        return this.requestCache
            .get(
                ctx,
                `ProductVariantService.variantsByProductId(${key.join(',')})`,
                () =>
                    new DataLoader<ID, Array<Translated<ProductVariant>>>(
                        productIds => this.getVariantsByProductIds(ctx, productIds, relations),
                        { cache: false },
                    ),
            )
            .load(productId);
    }

    private async getVariantsByProductIds(
        ctx: RequestContext,
        productIds: readonly ID[],
        relations?: RelationPaths<ProductVariant>,
    ): Promise<Array<Array<Translated<ProductVariant>>>> {
        const qb = (await this.buildProductVariantsQuery(ctx, {}, relations, true)).andWhere(
            'productvariant.productId IN (:...productIds)',
            { productIds },
        );
        await this.limitVariantsPerProduct(ctx, qb, productIds);
        const variants = await qb.getMany();
        const items = await this.applyPricesAndTranslateVariants(ctx, variants);
        const byProductId = new Map<string, Array<Translated<ProductVariant>>>();
        for (const item of items) {
            const group = byProductId.get(String(item.productId)) ?? [];
            group.push(item);
            byProductId.set(String(item.productId), group);
        }
        return productIds.map(id => byProductId.get(String(id)) ?? []);
    }

    /**
     * Applies the list limit to each Product of a query for the variants of several Products, in
     * the database, so that the variants over the limit are not loaded. The variants of a Product
     * are ranked in the order of the list, by a subquery with the same restrictions as `qb`.
     */
    private async limitVariantsPerProduct(
        ctx: RequestContext,
        qb: SelectQueryBuilder<ProductVariant>,
        productIds: readonly ID[],
    ): Promise<void> {
        const { shopListQueryLimit, adminListQueryLimit } = this.configService.apiOptions;
        const ranked = (await this.buildProductVariantsQuery(ctx, {}, [], true))
            .andWhere('productvariant.productId IN (:...productIds)', { productIds })
            .select('productvariant.id', 'id')
            .addSelect(
                'ROW_NUMBER() OVER (PARTITION BY productvariant.productId ORDER BY productvariant.id ASC)',
                'position',
            )
            .orderBy()
            .skip(undefined)
            .take(undefined);
        // getQuery() bypasses the repository proxy, which applies the strategy only when a query is
        // run, so it is applied here
        this.configService.authOptions.entityAccessControlStrategy.applyAccessControl?.(
            ranked,
            ProductVariant,
            ctx,
        );
        const alias = qb.escape('ranked_variants');
        qb.andWhere(
            `productvariant.id IN (SELECT ${alias}.${qb.escape('id')} FROM (${ranked.getQuery()}) ${alias} ` +
                `WHERE ${alias}.${qb.escape('position')} <= :perProductLimit)`,
        ).setParameters({
            ...ranked.getParameters(),
            perProductLimit: ctx.apiType === 'shop' ? shopListQueryLimit : adminListQueryLimit,
        });
    }

    /**
     * @description
     * The relations and the `customPropertyMap` which the {@link ListQueryBuilder} needs for the
     * filter fields of `ProductVariantFilterParameter` that are not columns of the variant:
     * `facetValueId`, `ownerStoreId` and `ownerSellerId`. Use it when building a list of variants
     * from the `ProductVariantListOptions` of the API.
     *
     * @internal
     */
    getListFilterMapping(options: ListQueryOptions<ProductVariant> | undefined): {
        relations: string[];
        customPropertyMap: Record<string, string>;
    } {
        const relations: string[] = [];
        const customPropertyMap: Record<string, string> = {};
        if (
            this.listQueryBuilder.filterObjectHasProperty<ProductVariantFilterParameter>(
                options?.filter,
                'facetValueId',
            )
        ) {
            relations.push('facetValues');
            customPropertyMap.facetValueId = 'facetValues.id';
        }
        // A variant is owned by its Product
        this.addProductOwnerFilterMap(options, customPropertyMap);
        return { relations, customPropertyMap };
    }

    private addProductOwnerFilterMap(
        options: ListQueryOptions<ProductVariant> | undefined,
        customPropertyMap: Record<string, string> = {},
    ): Record<string, string> {
        for (const ownerKey of ['ownerStoreId', 'ownerSellerId'] as const) {
            if (
                this.listQueryBuilder.filterObjectHasProperty<ProductVariantFilterParameter>(
                    options?.filter,
                    ownerKey,
                )
            ) {
                customPropertyMap[ownerKey] = `product.${ownerKey}`;
            }
        }
        return customPropertyMap;
    }

    private async buildProductVariantsQuery(
        ctx: RequestContext,
        options: ListQueryOptions<ProductVariant>,
        relations?: RelationPaths<ProductVariant>,
        ignoreQueryLimits = false,
    ) {
        const qb = this.listQueryBuilder.build(ProductVariant, options, {
            relations: [
                ...(relations || ['options', 'facetValues', 'facetValues.facet', 'assets', 'featuredAsset']),
                'taxCategory',
            ],
            orderBy: { id: 'ASC' },
            where: { deletedAt: IsNull() },
            ctx,
            customPropertyMap: this.addProductOwnerFilterMap(options),
            ignoreQueryLimits,
        });

        if (ctx.apiType === 'shop') {
            // Also restricts the query to the active Store
            await this.storeEnabledChecker.applyToQuery(ctx, qb, ProductVariant);
            // Nor a variant which the active buyer may not see
            await this.buyerVisibilityService.applyActiveBuyerVariantCondition(ctx, qb, qb.alias);
        } else if (readsSellerRowsOnly(ctx)) {
            // The variants of the Seller's own Products
            restrictToSellerRows(qb, ctx);
        } else {
            // A global context without a Store reads the variants of every Store
            const storeId = getReadScope(ctx).catalogStoreId;
            if (storeId != null) {
                this.storeAssignmentService.restrictToStoreMembers(
                    qb,
                    ProductVariant,
                    'productvariant',
                    storeId,
                );
            }
        }
        return qb;
    }

    /**
     * @description
     * Returns a {@link PaginatedList} of all ProductVariants associated with the given Collection.
     */
    async getVariantsByCollectionId(
        ctx: RequestContext,
        collectionId: ID,
        options: ListQueryOptions<ProductVariant>,
        relations: RelationPaths<ProductVariant> = [],
    ): Promise<PaginatedList<Translated<ProductVariant>>> {
        const isShop = ctx.apiType === 'shop';
        const qb = this.listQueryBuilder
            .build(ProductVariant, options, {
                relations: unique([...relations, 'taxCategory']),
                // In the Shop API, the per-Store enabled check below restricts the query to the
                // active Store, so the ListQueryBuilder does not need to join it as well
                storeId: isShop ? undefined : getReadScope(ctx).catalogStoreId,
                ctx,
                customPropertyMap: this.addProductOwnerFilterMap(options),
                // After any sort of the options: without one, the database may return the variants
                // in any order, which depends on the query plan of the Store conditions
                orderBy: options?.sort?.id ? undefined : { id: 'ASC' },
            })
            .leftJoin('productvariant.collections', 'collection')
            .leftJoin('productvariant.product', 'product')
            .andWhere('product.deletedAt IS NULL')
            .andWhere('productvariant.deletedAt IS NULL')
            .andWhere('collection.id = :collectionId', { collectionId });

        if (isShop) {
            // Both the Product and the variant must be available in the active Store
            await this.storeEnabledChecker.applyToQuery(ctx, qb, Product, 'product');
            await this.storeEnabledChecker.applyToQuery(ctx, qb, ProductVariant);
            // The Collection itself stays, even when the buyer may see none of its variants
            await this.buyerVisibilityService.applyActiveBuyerVariantCondition(ctx, qb, qb.alias);
        }

        return qb.getManyAndCount().then(async ([variants, totalItems]) => {
            const items = await this.applyPricesAndTranslateVariants(ctx, variants);
            return {
                items,
                totalItems,
            };
        });
    }

    /**
     * @description
     * The base prices of the variant, one per currency: its entries at quantity 1 in the base lists
     * of the active Store, or in a global context the global default lists. The Admin API shows them as `ProductVariant.prices`. The price that
     * applies in a Market can differ: other {@link PriceList}s can apply over the base.
     *
     * @since 4.0.0 - the base prices, not the ProductVariantPrices of the Store
     */
    async getProductVariantPrices(ctx: RequestContext, productVariantId: ID): Promise<BasePrice[]> {
        const prices = await this.getBasePriceLoader(ctx).load(productVariantId);
        return prices;
    }

    /** One loader per request, so that the prices of a list of variants are read in one query. */
    private getBasePriceLoader(ctx: RequestContext): DataLoader<ID, BasePrice[]> {
        const scope = ctx.isGlobal ? 'global' : String(getReadScope(ctx).storeId);
        return this.requestCache.get(
            ctx,
            `ProductVariantService.basePrices.${scope}`,
            () =>
                new DataLoader<ID, BasePrice[]>(
                    async ids => {
                        const prices = await this.basePriceService.getPrices(ctx, [...ids]);
                        return ids.map(id => prices.get(String(id)) ?? []);
                    },
                    { cache: false },
                ),
        );
    }

    /**
     * @description
     * Returns the ProductVariant associated with the given {@link OrderLine}.
     */
    async getVariantByOrderLineId(ctx: RequestContext, orderLineId: ID): Promise<Translated<ProductVariant>> {
        const { productVariant } = await this.connection.getEntityOrThrow(ctx, OrderLine, orderLineId, {
            relations: ['productVariant', 'productVariant.taxCategory'],
            includeSoftDeleted: true,
        });
        return this.translator.translate(await this.applyStorePriceAndTax(productVariant, ctx), ctx);
    }

    /**
     * @description
     * Returns the {@link ProductOption}s for the given ProductVariant.
     */
    getOptionsForVariant(ctx: RequestContext, variantId: ID): Promise<Array<Translated<ProductOption>>> {
        return findInCatalogOfRead(ctx, this.connection, ProductVariant, [variantId], {
            relations: ['options'],
        }).then(([variant]) => (!variant ? [] : variant.options.map(o => this.translator.translate(o, ctx))));
    }

    /**
     * @description
     * Returns the FacetValues of the variant which the active Store sees. It does not check that the
     * variant is in the Store: the caller resolves a field of a variant it has read there.
     *
     * @internal
     */
    getFacetValuesForVariant(ctx: RequestContext, variantId: ID): Promise<Array<Translated<FacetValue>>> {
        // Limited by owner only: a global value is seen in every Store, whether or not it was ever
        // assigned to the Store, also on a Seller's variant
        return this.connection
            .getRepository(ctx, FacetValue)
            .find({
                where: { productVariants: { id: variantId } },
                relations: { facet: true },
            })
            .then(facetValues =>
                facetValues
                    // A Store sees the global FacetValues and its own, even on a global variant.
                    .filter(value => isReadableOwned(ctx, value))
                    .map(value => this.translator.translate(value, ctx, ['facet'])),
            );
    }

    /**
     * @description
     * Returns the Product associated with the ProductVariant. Whereas the `ProductService.findOne()`
     * method performs a large multi-table join with all the typical data needed for a "product detail"
     * page, this method returns only the Product itself.
     */
    async getProductForVariant(ctx: RequestContext, variant: ProductVariant): Promise<Translated<Product>> {
        let product;

        if (!variant.product) {
            product = await this.connection.getEntityOrThrow(ctx, Product, variant.productId, {
                includeSoftDeleted: true,
            });
        } else {
            product = variant.product;
        }

        return this.translator.translate(product, ctx);
    }

    /**
     * @description
     * Returns the number of saleable units of the ProductVariant, i.e. how many are available
     * for purchase by Customers. This is determined by the ProductVariant's `stockOnHand` value,
     * as well as the `outOfStockThreshold` of the ProductVariant, or of the Store of `ctx` when
     * the variant uses the Store's threshold.
     *
     * Pass `{ lockStockLevels: true }` when the result is used to decide whether stock may be
     * allocated. This holds a write lock on the StockLevel rows until the surrounding
     * transaction commits, so that two concurrent checkouts cannot both pass the check and
     * then both allocate the same units. See {@link StockLevelService.getAvailableStock}.
     *
     * The active {@link StockReservation}s of the offer are subtracted too, except those of
     * `options.orderId`, so that an Order does not compete with its own reservations. See
     * {@link StockReservationService.getSaleableStock}.
     *
     * @since 3.7.4 - Added the `options` parameter
     * @since 4.0.0 - Subtracts the active stock reservations
     */
    async getSaleableStockLevel(
        ctx: RequestContext,
        variant: ProductVariant,
        options?: StockLevelReadOptions,
    ): Promise<number> {
        return this.stockReservationService.getSaleableStock(ctx, variant, options);
    }

    /**
     * The lowest value `stockOnHand` may be set to: the lowest out-of-stock threshold of the
     * Stores in which the variant is tracked, or 0 if it is tracked in none. `stockOnHand` is
     * shared by every Store of the variant, so tracking and the threshold are decided per Store
     * of the variant, not by the Store of the request. The same update then passes or fails
     * whichever Store the Administrator is in.
     */
    private async getStockOnHandLowerLimit(ctx: RequestContext, variant: ProductVariant): Promise<number> {
        // Read separately rather than as a relation of the variant being updated, so that saving
        // the variant cannot touch its Listings. The Stores of which the variant is a member, with
        // or without a Listing row, also where it is paused. A Store where only a Seller sells it
        // does not count: the Seller's stock is in the Seller's own locations.
        const storeIds =
            (
                await this.storeAssignmentService.getStoreIdsOfMembers(
                    ctx,
                    ProductVariant,
                    [variant.id],
                    undefined,
                    {
                        sellerOffers: false,
                    },
                )
            ).get(String(variant.id)) ?? [];
        const thresholds: number[] = [];
        for (const storeId of storeIds) {
            const storeCtx = await this.requestContextService.forStore(ctx, storeId);
            // Tracked if the variant/Store says so, or if any of its StockLevels overrides that
            // to tracked: the same rule the stock lock uses.
            const tracked = await this.stockLevelService.getTrackedVariantIds(storeCtx, [variant.id]);
            if (tracked.length && storeCtx.store) {
                thresholds.push(resolveOutOfStockThreshold(variant, storeCtx.store));
            }
        }
        return thresholds.length ? Math.min(...thresholds) : 0;
    }

    /**
     * @description
     * Returns the stockLevel to display to the customer, as specified by the configured
     * {@link StockDisplayStrategy}. The stock reservations of the active Order of the session do
     * not count, so a Customer does not see their own cart as missing stock.
     */
    async getDisplayStockLevel(ctx: RequestContext, variant: ProductVariant): Promise<string> {
        const { stockDisplayStrategy } = this.configService.catalogOptions;
        const saleableStockLevel = await this.getSaleableStockLevel(ctx, variant, {
            orderId: ctx.session?.activeOrderId,
        });
        return stockDisplayStrategy.getStockLevel(ctx, variant, saleableStockLevel);
    }

    /**
     * @description
     * Returns the number of fulfillable units of the ProductVariant, equivalent to stockOnHand
     * for those variants which are tracking inventory.
     */
    async getFulfillableStockLevel(ctx: RequestContext, variant: ProductVariant): Promise<number> {
        const available = await this.stockLevelService.getAvailableStock(ctx, variant.id, {
            productVariant: variant,
        });
        const { stockOnHand } = available;
        if (await this.stockLevelService.hasUntrackedStock(ctx, variant, available)) {
            return Number.MAX_SAFE_INTEGER;
        }
        return stockOnHand;
    }

    async create(
        ctx: RequestContext,
        input: CreateProductVariantInput[],
    ): Promise<Array<Translated<ProductVariant>>> {
        const ids: ID[] = [];
        // No up-front stock lock here, unlike `update()`: each variant is created in this loop, so
        // its StockLevel rows do not exist until `createSingle` inserts them and no other
        // transaction can be holding them. The ids are not even known before the loop runs.
        for (const productInput of input) {
            const id = await this.createSingle(ctx, productInput);
            ids.push(id);
        }
        const createdVariants = await this.findByIds(ctx, ids);
        await this.eventBus.publish(new ProductVariantEvent(ctx, createdVariants, 'created', input));
        return createdVariants;
    }

    async update(
        ctx: RequestContext,
        input: UpdateProductVariantInput[],
    ): Promise<Array<Translated<ProductVariant>>> {
        // Lock every variant whose stock this call adjusts before the loop below touches any of it.
        // The loop visits the variants in input order, and a bulk update can share variants with a
        // concurrent settlement or order modification; taking the locks up front in the shared
        // order is what stops the two from deadlocking. Untracked variants are included because the
        // adjustment derives its delta from the current `stockOnHand` either way.
        await this.stockLevelService.lockStockLevelsForVariants(
            ctx,
            input.filter(i => i.stockOnHand != null || i.stockLevels).map(i => i.id),
            { includeUntrackedVariants: true },
        );
        for (const productInput of input) {
            await this.updateSingle(ctx, productInput);
        }
        const updatedVariants = await this.findByIds(
            ctx,
            input.map(i => i.id),
        );
        await this.eventBus.publish(new ProductVariantEvent(ctx, updatedVariants, 'updated', input));
        return updatedVariants;
    }

    private async createSingle(ctx: RequestContext, input: CreateProductVariantInput): Promise<ID> {
        // optionIds is nullable in the GraphQL input, so it can arrive as null. Both checks
        // below read its length, so normalise it first.
        input.optionIds ??= [];
        // A variant follows its Product: only the Product's owner, or a global admin, may add one.
        await this.assertCanEditProducts(
            ctx,
            [input.productId],
            [Permission.CreateCatalog, Permission.CreateProduct],
        );
        await this.validateVariantOptionIds(ctx, input.productId, input.optionIds);
        await this.assertOptionCombinationIsUnused(ctx, input.productId, input.optionIds);
        await this.assertSkuIsUnused(ctx, input.productId, input.sku);
        input.taxCategoryId = (await this.getTaxCategoryForNewVariant(ctx, input.taxCategoryId)).id;
        const inputWithoutPrice = {
            ...input,
        };
        delete inputWithoutPrice.price;
        delete inputWithoutPrice.copyPricesToListedStores;
        const createdVariant = await this.translatableSaver.create({
            ctx,
            input: inputWithoutPrice,
            entityType: ProductVariant,
            translationType: ProductVariantTranslation,
            beforeSave: async variant => {
                const { optionIds } = input;
                if (optionIds && optionIds.length) {
                    const selectedOptions = await this.connection
                        .getRepository(ctx, ProductOption)
                        .find({ where: { id: In(optionIds) } });
                    variant.options = selectedOptions;
                }
                if (input.facetValueIds) {
                    variant.facetValues = await this.facetValueService.findByIds(ctx, input.facetValueIds);
                }
                variant.product = { id: input.productId } as any;
                variant.taxCategory = { id: input.taxCategoryId } as any;
                await this.assetService.updateFeaturedAsset(ctx, variant, input);
            },
            typeOrmSubscriberData: {
                // The Store of the variant's Listing: none in a context without a Store
                storeId: ctx.store?.id,
                taxCategoryId: input.taxCategoryId,
            },
        });
        const productOwner = await this.getProductOwner(ctx, input.productId);
        // A Seller context adds a variant to the Seller's Product, which it holds in no Store (see
        // ProductService.create()), so the variant gets no Listing in the context's Store
        const heldInNoStore = ctx.isSellerContext;
        // A context without a Store lists the variant nowhere, as it does the Product
        const contextStoreIds = heldInNoStore || !ctx.store ? [] : [ctx.store.id];
        // The shop's Listing in the active Store, before the Store values of the input (Store-scoped
        // custom fields) are written to it
        await this.withListingEvents(
            ctx,
            [createdVariant],
            contextStoreIds,
            async () => {
                if (contextStoreIds.length) {
                    await this.storeAssignmentService.assignRowsToStores(
                        ctx,
                        ProductVariant,
                        createdVariant.id,
                        contextStoreIds,
                    );
                }
                await this.customFieldRelationService.updateRelations(
                    ctx,
                    ProductVariant,
                    input,
                    createdVariant,
                );
                await this.assetService.updateEntityAssets(ctx, createdVariant, input);
                if (productOwner.ownerSellerId != null) {
                    // The shop never sells a variant of a Seller's Product (see ProductService.create())
                    for (const storeId of contextStoreIds) {
                        await this.storeEnabledChecker.updateStoreListingStatus(
                            ctx,
                            ProductVariant,
                            createdVariant.id,
                            StoreListingStatus.PAUSED,
                            storeId,
                        );
                    }
                }
            },
            { created: true },
        );
        const plainValuesCtx = await this.plainValuesContext(ctx, input.productId, input);
        if (input.stockOnHand != null || input.stockLevels) {
            await this.stockMovementService.adjustProductVariantStock(
                input.stockLevels ? ctx : plainValuesCtx,
                createdVariant.id,
                // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                input.stockLevels || input.stockOnHand!,
            );
        }

        // A variant created without a price has none, rather than a price of 0
        await this.writeBasePrices(plainValuesCtx, createdVariant.id, input);
        // Seed a StockLevel for the current store's stock locations (idempotent), so that for a
        // variant created directly within a non-default store the store-filtered `stockLevels`
        // field resolves to a real entry rather than an empty array until stock is first adjusted.
        if (!heldInNoStore && ctx.store) {
            await this.ensureStockLevelsForStore(ctx, [createdVariant.id], ctx.store.id);
        }

        // The variant is listed wherever its Product is. A Store which lists the Product without a row
        // (its owner Store, or an ALL_EXCEPT Store for a global Product) lists the variant without a Listing
        // too. Any other Store with a row for the Product gets a Listing and the Product's options.
        // The owner check above has allowed the variant, so the user needs no permission in those
        // Stores. For a Store-owned Product, `writeBasePrices` above writes any price supplied
        // in a global request to the owner Store.
        const { ownerStoreId } = productOwner;
        const productStoreIds = unique([
            ...(await this.storeAssignmentService.getScopeIdsOfRows(ctx, Product, input.productId)),
            ...(ownerStoreId != null ? [ownerStoreId] : []),
        ]);
        for (const storeId of productStoreIds) {
            if (!contextStoreIds.some(id => idsAreEqual(id, storeId))) {
                await this.assignVariantsToStoreUnchecked(
                    ctx,
                    [createdVariant.id],
                    await this.connection.getEntityOrThrow(ctx, Store, storeId),
                    {},
                    { created: true, skipPriceCopy: input.copyPricesToListedStores === false },
                );
            }
        }

        return createdVariant.id;
    }

    private async updateSingle(ctx: RequestContext, input: UpdateProductVariantInput): Promise<ID> {
        const existingVariant = await this.connection.getEntityOrThrow(ctx, ProductVariant, input.id, {
            storeId: getReadScope(ctx).catalogStoreId,
            relations: ['facetValues', 'assets', 'options'],
        });
        // An update replaces only the FacetValues the context sees, and keeps the others
        const hiddenFacetValues = getFacetValuesHiddenFromContext(ctx, existingVariant.facetValues);
        // A variant follows its Product. Others may set the per-Store values: the price in the
        // Store's base list and the stock levels.
        await this.ownerAccessChecker.assertCanUpdate(ctx, {
            owner: await this.getProductOwner(ctx, existingVariant.productId),
            entityType: ProductVariant,
            entity: existingVariant,
            input,
            storeFields: ['price', 'prices', 'stockOnHand', 'stockLevels'],
            currentValues: {
                assetIds: [...existingVariant.assets]
                    .sort((a, b) => a.position - b.position)
                    .map(a => a.assetId),
                facetValueIds: existingVariant.facetValues
                    .filter(fv => !hiddenFacetValues.includes(fv))
                    .map(fv => fv.id),
                optionIds: existingVariant.options.map(option => option.id),
            },
            orderedFields: ['assetIds'],
            permissions: [Permission.UpdateCatalog, Permission.UpdateProduct],
        });
        if (
            input.stockOnHand &&
            input.stockOnHand < (await this.getStockOnHandLowerLimit(ctx, existingVariant))
        ) {
            throw new UserInputError('error.stockonhand-cannot-be-negative');
        }
        if (input.optionIds) {
            await this.validateVariantOptionIds(ctx, existingVariant.productId, input.optionIds);
        }
        // An unchanged SKU is not checked, so that duplicates from before v4 can still be edited
        if (input.sku != null && input.sku !== existingVariant.sku) {
            await this.assertSkuIsUnused(ctx, existingVariant.productId, input.sku, existingVariant.id);
        }
        const inputWithoutPriceAndStockLevels = {
            ...input,
        };
        delete inputWithoutPriceAndStockLevels.price;
        delete inputWithoutPriceAndStockLevels.stockLevels;
        const updatedVariant = await this.translatableSaver.update({
            ctx,
            input: inputWithoutPriceAndStockLevels,
            entityType: ProductVariant,
            translationType: ProductVariantTranslation,
            beforeSave: async v => {
                if (input.taxCategoryId) {
                    const taxCategory = await this.taxCategoryService.findOne(ctx, input.taxCategoryId);
                    if (taxCategory) {
                        v.taxCategory = taxCategory;
                    }
                }
                if (input.optionIds && input.optionIds.length) {
                    const selectedOptions = await this.connection
                        .getRepository(ctx, ProductOption)
                        .find({ where: { id: In(input.optionIds) } });
                    v.options = selectedOptions;
                }
                if (input.facetValueIds) {
                    v.facetValues = [
                        ...hiddenFacetValues,
                        ...(await this.facetValueService.findByIds(ctx, input.facetValueIds)),
                    ];
                }
                if (input.stockOnHand != null || input.stockLevels) {
                    await this.stockMovementService.adjustProductVariantStock(
                        input.stockLevels
                            ? ctx
                            : await this.plainValuesContext(ctx, existingVariant.productId, input),
                        existingVariant.id,
                        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                        input.stockLevels || input.stockOnHand!,
                    );
                }
                await this.assetService.updateFeaturedAsset(ctx, v, input);
                await this.assetService.updateEntityAssets(ctx, v, input);
            },
            typeOrmSubscriberData: {
                // The Store of the Listing whose values are written: none in a context without a Store
                storeId: ctx.store?.id,
                taxCategoryId: input.taxCategoryId,
            },
        });
        await this.customFieldRelationService.updateRelations(ctx, ProductVariant, input, updatedVariant);
        await this.writeBasePrices(
            await this.plainValuesContext(ctx, existingVariant.productId, input),
            input.id,
            input,
        );
        return updatedVariant.id;
    }

    /**
     * The context of the plain `price` and `stockOnHand` of an input. A global context without a
     * Store has no currency and no default StockLocation, so for a Product which a Store owns they
     * go to that Store: the currency of its default Market and its default StockLocation. For a
     * global Product they stay in the global context, which refuses them: pass `prices` with a
     * currency and `stockLevels` with a location.
     */
    private async plainValuesContext(
        ctx: RequestContext,
        productId: ID,
        input: CreateProductVariantInput | UpdateProductVariantInput,
    ): Promise<RequestContext> {
        const hasPlainValue = input.price != null || (input.stockOnHand != null && !input.stockLevels);
        if (!hasPlainValue || !ctx.isGlobal || ctx.store || ctx.isSellerContext) {
            return ctx;
        }
        const product = await this.connection.getRepository(ctx, Product).findOne({
            where: { id: productId },
            select: { id: true, ownerStoreId: true },
            withDeleted: true,
        });
        return product?.ownerStoreId != null
            ? this.requestContextService.forStore(ctx, product.ownerStoreId)
            : ctx;
    }

    /**
     * Writes the `price` and `prices` of a create or update input to the base lists of the context:
     * `price` in the currency of the context, and each of `prices` in its currency, deleted when its
     * `delete` flag is set.
     */
    private async writeBasePrices(
        ctx: RequestContext,
        productVariantId: ID,
        input: CreateProductVariantInput | UpdateProductVariantInput,
    ) {
        if (input.price != null) {
            await this.basePriceService.setPrice(ctx, productVariantId, { price: input.price });
        }
        for (const priceInput of input.prices ?? []) {
            if (!priceInput) {
                continue;
            }
            if ('delete' in priceInput && priceInput.delete === true) {
                await this.basePriceService.deletePrice(ctx, productVariantId, priceInput.currencyCode);
            } else {
                await this.basePriceService.setPrice(ctx, productVariantId, {
                    price: priceInput.price,
                    currencyCode: priceInput.currencyCode,
                    customFields: priceInput.customFields,
                });
            }
        }
    }

    /**
     * @description
     * Soft-deletes the ProductVariant(s) with the given id(s).
     *
     * The lookup is scoped to the catalog the context reads, so an id which is not in it throws an
     * {@link EntityNotFoundError}. Previously an unknown or
     * out-of-store id was silently reported as deleted.
     *
     * @param checkChannel - Set to `false` only for trusted internal cascades which have
     * already verified the parent entity's Store, such as `ProductService.softDelete`.
     * A global Product deletion must reach every one of its variants, including any which
     * were individually removed from the active Store.
     */
    async softDelete(
        ctx: RequestContext,
        id: ID | ID[],
        checkChannel: boolean = true,
    ): Promise<DeletionResponse> {
        const ids = Array.isArray(id) ? id : [id];
        let variants: ProductVariant[];
        if (checkChannel) {
            variants = await findInCatalogOfRead(ctx, this.connection, ProductVariant, ids);
            const missingId = ids.find(candidate => !variants.some(v => idsAreEqual(v.id, candidate)));
            if (missingId != null) {
                throw new EntityNotFoundError('ProductVariant', missingId);
            }
            // A variant follows its Product. Without the store check, the caller has checked the Product.
            await this.assertCanEditProducts(ctx, unique(variants.map(v => v.productId)), [
                Permission.DeleteCatalog,
                Permission.DeleteProduct,
            ]);
        } else {
            variants = await this.connection
                .getRepository(ctx, ProductVariant)
                .find({ where: { id: In(ids) } });
        }
        for (const variant of variants) {
            variant.deletedAt = new Date();
        }
        await this.connection.getRepository(ctx, ProductVariant).save(variants, { reload: false });
        await this.eventBus.publish(new ProductVariantEvent(ctx, variants, 'deleted', id));
        return {
            result: DeletionResult.DELETED,
        };
    }

    /**
     * @description
     * This method is intended to be used by the ProductVariant GraphQL entity resolver to resolve the
     * price-related fields which need to be populated at run-time using the `applyStorePriceAndTax`
     * method.
     *
     * Is optimized to make as few DB calls as possible using caching based on the open request.
     */
    async hydratePriceFields<F extends 'currencyCode' | 'price' | 'priceWithTax' | 'taxRateApplied'>(
        ctx: RequestContext,
        variant: ProductVariant,
        priceField: F,
    ): Promise<ProductVariant[F]> {
        const hydratedVariant = await this.getVariantWithPrices(ctx, variant);
        return hydratedVariant[priceField];
    }

    /**
     * @description
     * Calculates the unit price of the ProductVariant for a buyer, the given quantity and the given
     * pricing data, without an Order. It applies the Store price and tax (as for the `price` and
     * `priceWithTax` fields), and then runs the configured {@link ProductVariantBuyerPriceStrategy}.
     * The buyer is the `buyer` option, or else the Buyer of the active User from the
     * {@link BuyerIdentityService}.
     *
     * Returns `undefined` if the variant or its Product is not available in the active Store, or
     * the request's Market or SalesChannel hides it (see {@link StoreEnabledChecker}). Then the
     * strategy does not run. It also returns `undefined` if
     * the strategy gives no price for this buyer. The result has the `metadata`
     * of the strategy result. It is not a field of the GraphQL `BuyerPrice` type, but a field resolver
     * of a plugin can read it from the parent object.
     *
     * The result is the base unit price of the buyer, not a guarantee of the final cart price. The tax
     * rate comes from the tax zone of the active session, and the cart uses the tax zone of the Order.
     *
     * The strategy receives a copy of the variant and of the data, so the given objects do not change.
     * Vendure does not cache the result: the strategy runs on each call.
     *
     * @since 4.0.0
     */
    async calculateBuyerPrice(
        ctx: RequestContext,
        variant: ProductVariant,
        options: BuyerPriceOptions = {},
    ): Promise<BuyerPriceResult | undefined> {
        const {
            quantity = 1,
            data,
            buyer = this.buyerIdentityService.forActiveUser(ctx),
            sellerId = null,
        } = options;
        if (!Number.isInteger(quantity) || quantity < 1) {
            throw new UserInputError('error.buyer-price-quantity-must-be-positive');
        }
        if (
            !(await this.hasOffer(ctx, variant, sellerId)) ||
            (await this.storeEnabledChecker.getCatalogGateReason(ctx, variant)) ||
            !(await this.buyerVisibilityService.isVisibleToBuyer(ctx, variant.id, { buyer: options.buyer }))
        ) {
            return undefined;
        }
        return this.runBuyerPriceStrategy(ctx, variant, { quantity, data, buyer, sellerId });
    }

    /**
     * True if the variant has the offer in the Store of the context: the shop's, if the Store sells
     * it, or the Seller's, if the Seller has a `LISTED` Listing of it there.
     */
    private async hasOffer(
        ctx: RequestContext,
        variant: ProductVariant,
        sellerId: ID | null,
    ): Promise<boolean> {
        if (sellerId == null) {
            return this.isAvailableInActiveStore(ctx, variant);
        }
        const offers = await this.productPriceApplicator.getCatalogOffers(
            ctx,
            await this.getVariantWithPrices(ctx, variant),
        );
        return !!offers?.sellers.has(String(sellerId));
    }

    /**
     * Runs the ProductVariantBuyerPriceStrategy for a variant that is available in the active Store.
     */
    private async runBuyerPriceStrategy(
        ctx: RequestContext,
        variant: ProductVariant,
        {
            quantity,
            data,
            buyer,
            sellerId = null,
        }: { quantity: number; data?: Record<string, unknown>; buyer: Buyer; sellerId?: ID | null },
    ): Promise<BuyerPriceResult | undefined> {
        const shopVariant = await this.getVariantWithPrices(ctx, variant);
        const hydratedVariant =
            sellerId == null
                ? shopVariant
                : await this.productPriceApplicator.copyWithOfferPrice(ctx, shopVariant, sellerId);
        const { productVariantBuyerPriceStrategy } = this.configService.catalogOptions;
        const result = await productVariantBuyerPriceStrategy.calculateUnitPrice(
            ctx,
            new ProductVariant(hydratedVariant),
            { quantity, data: structuredClone(data), buyer, sellerId },
        );
        if (!result) {
            return undefined;
        }
        const { price, priceIncludesTax, metadata } = result;
        const taxRate = hydratedVariant.taxRateApplied;
        return {
            productVariantId: variant.id,
            price: roundMoney(priceIncludesTax ? taxRate.netPriceOf(price) : price),
            priceWithTax: roundMoney(priceIncludesTax ? price : taxRate.grossPriceOf(price)),
            metadata,
        };
    }

    /**
     * @description
     * Calculates the buyer prices of several ProductVariants, as {@link ProductVariantService.calculateBuyerPrice}
     * does for one variant. It loads the variants of all inputs in one database query, and then runs the
     * strategy once for each input. The result has one item for each input, in the order of the inputs.
     * An item is `undefined` if the variant does not exist in the active Store or is deleted, and for
     * the same reasons as in `calculateBuyerPrice()`.
     *
     * @since 4.0.0
     */
    async calculateBuyerPrices(
        ctx: RequestContext,
        inputs: Array<BuyerPriceOptions & { productVariantId: ID }>,
    ): Promise<Array<BuyerPriceResult | undefined>> {
        const variants = await findInCatalogOfRead(
            ctx,
            this.connection,
            ProductVariant,
            unique(inputs.map(input => input.productVariantId)),
            {
                relations: ['product', 'taxCategory'],
                where: { deletedAt: IsNull() },
            },
        );
        return Promise.all(
            inputs.map(async input => {
                const variant = variants.find(v => idsAreEqual(v.id, input.productVariantId));
                return variant ? this.calculateBuyerPrice(ctx, variant, input) : undefined;
            }),
        );
    }

    /**
     * @description
     * Whether the ProductVariant can be bought in the active Store and, if not, the first reason
     * in this order:
     *
     * * `NOT_LISTED`: the variant or its Product is not enabled in the active Store. A variant
     *   with no price at all in the Store counts as not enabled there.
     * * `NOT_IN_MARKET`: the request's Market excludes the variant or its Product.
     * * `NOT_IN_SALES_CHANNEL`: the assortment of the request's SalesChannel does not offer it.
     * * `NOT_VISIBLE_TO_BUYER`: a {@link BuyerVisibilityStrategy} hides the variant from the buyer.
     *   This is checked in the Shop API, and elsewhere only when the `buyer` option is given. With
     *   the `buyer` option outside the Shop API, the status has the `detail` of the strategy.
     * * `PRICE_MISSING`: the variant has a price in the Store, but not in the currency of the
     *   context, and the {@link ProductVariantBuyerPriceStrategy} gives none either.
     * * `PRICE_ON_REQUEST`: the strategy gives no price for the buyer (price on request).
     * * `OUT_OF_STOCK`: the variant tracks its inventory and has no saleable stock.
     *
     * With the `sellerId` option, the status is that of the {@link Seller}'s offer: it is listed by the
     * Seller's approved {@link Listing} in the Store, and its stock is in the Seller's own
     * StockLocations. Without it, it is the shop's own offer.
     *
     * The buyer is the `buyer` option. Without it, it is the Buyer of the active User in the Shop API,
     * and a buyer without a Customer in the Admin API. The strategy runs for a quantity of 1 with no
     * pricing data, so a line with OrderLine custom fields can still get a price in the cart.
     *
     * The stock reservations of the `orderId` option do not count against the stock, so that the
     * lines of an Order are not out of stock because of their own reservations. Without it, those
     * of the active Order of the session do not count.
     *
     * The `fresh` option checks buyer visibility without the cached keys of the buyer (see
     * {@link BuyerVisibilityService}).
     *
     * @since 4.0.0
     */
    async getPurchasableStatus(
        ctx: RequestContext,
        variant: ProductVariant,
        options: { buyer?: Buyer; sellerId?: ID | null; orderId?: ID; fresh?: boolean } = {},
    ): Promise<PurchasableStatus> {
        const sellerId = options.sellerId ?? null;
        if (options.buyer || options.orderId != null || options.fresh) {
            return this.findPurchasableStatus(ctx, variant, {
                buyer: options.buyer ?? this.getDefaultBuyer(ctx),
                explicitBuyer: !!options.buyer,
                sellerId,
                orderId: options.orderId,
                fresh: options.fresh,
            });
        }
        // Once for each variant, offer and request, for the default buyer
        return this.requestCache.get(
            ctx,
            `ProductVariantService.purchasable(${variant.id}:${String(sellerId)})`,
            () =>
                this.findPurchasableStatus(ctx, variant, {
                    buyer: this.getDefaultBuyer(ctx),
                    explicitBuyer: false,
                    sellerId,
                }),
        );
    }

    /**
     * @description
     * Returns why the offer of the ProductVariant cannot be bought at any quantity, or undefined
     * if it passes every such gate. These are the first gates of `getPurchasableStatus()`, which
     * runs them in the same order: `NOT_LISTED`, then `NOT_IN_MARKET` and `NOT_IN_SALES_CHANNEL`
     * for the Market and SalesChannel of the context, then `NOT_VISIBLE_TO_BUYER`. Use it where the
     * price and the stock depend on more than the variant, such as the quantity and the custom
     * fields of an OrderLine, and are checked apart.
     *
     * The `sellerId`, `buyer` and `fresh` options are those of `getPurchasableStatus()`. With
     * `allowDisabled`, the shop's own offer of a variant that is not enabled in the Store, or whose
     * Product is not, passes the listing gate. A Seller's offer still needs its Listing.
     *
     * @internal
     */
    async getOfferGateReason(
        ctx: RequestContext,
        variant: ProductVariant,
        options: { buyer?: Buyer; sellerId?: ID | null; fresh?: boolean; allowDisabled?: boolean } = {},
    ): Promise<NotPurchasableCause | undefined> {
        return this.findOfferGateReason(ctx, variant, {
            buyer: options.buyer ?? this.getDefaultBuyer(ctx),
            explicitBuyer: !!options.buyer,
            sellerId: options.sellerId ?? null,
            fresh: options.fresh,
            allowDisabled: options.allowDisabled,
        });
    }

    /**
     * @description
     * The offers of the ProductVariant in the Store and Market of the context: the shop's own, if the
     * Store sells it, and one for each Seller with a `LISTED` Listing of it in the Store. Each has
     * its catalog price, the saleable stock of its stock locations, whether it can be bought, and,
     * when the request has a buyer, its buyer price at a quantity of 1. A variant which the request's
     * Market or SalesChannel hides has no offers.
     *
     * The Sellers' Listings are found by the query of the shop's prices, so a Store without Seller
     * offers needs no other query.
     *
     * @since 4.0.0
     */
    async getOffers(
        ctx: RequestContext,
        variant: ProductVariant,
        options: { buyer?: Buyer } = {},
    ): Promise<ProductVariantOffer[]> {
        if (options.buyer) {
            return this.findOffers(ctx, variant, options.buyer, true, options.buyer);
        }
        return this.requestCache.get(ctx, `ProductVariantService.offers(${variant.id})`, () =>
            this.findOffers(ctx, variant, this.getDefaultBuyer(ctx), this.getOfferBuyer(ctx) != null),
        );
    }

    /**
     * @description
     * The default offer of the ProductVariant, which the configured {@link OfferSelectionStrategy}
     * selects among its offers (see `getOffers()`), or `undefined` for none. Only a variant with an
     * offer of a Seller needs the strategy: otherwise the default offer is the shop's.
     *
     * The strategy compares the buyer prices of the `buyer` option or, without it, of the logged-in
     * Customer in the Shop API: the same buyer whose prices `getOffers()` gives.
     *
     * @since 4.0.0
     */
    async getDefaultOffer(
        ctx: RequestContext,
        variant: ProductVariant,
        options: { buyer?: Buyer } = {},
    ): Promise<ProductVariantOffer | undefined> {
        const offers = await this.getOffers(ctx, variant, options);
        if (!offers.some(offer => offer.sellerId != null)) {
            return offers[0];
        }
        const { offerSelectionStrategy } = this.configService.catalogOptions;
        return offerSelectionStrategy.selectOffer(
            ctx,
            variant,
            offers,
            options.buyer ?? this.getOfferBuyer(ctx),
        );
    }

    /**
     * The buyer of the request's offers when no buyer is given: the logged-in Customer in the Shop
     * API. An anonymous request, and the Admin API, have none, so their offers have no buyer price.
     */
    private getOfferBuyer(ctx: RequestContext): Buyer | undefined {
        return ctx.apiType === 'shop' && ctx.activeUserId != null
            ? this.buyerIdentityService.forActiveUser(ctx)
            : undefined;
    }

    /**
     * The buyer for which an offer's purchasable status is checked when no buyer is given: the Buyer
     * of the active User in the Shop API, and a buyer without a Customer in the Admin API.
     */
    private getDefaultBuyer(ctx: RequestContext): Buyer {
        return ctx.apiType === 'shop'
            ? this.buyerIdentityService.forActiveUser(ctx)
            : this.buyerIdentityService.forCustomer(ctx, undefined);
    }

    /**
     * `visibilityBuyer` is the explicit buyer whose visibility is checked; without one, that of the
     * active buyer in the Shop API, as `getPurchasableStatus()` decides.
     */
    private async findOffers(
        ctx: RequestContext,
        variant: ProductVariant,
        buyer: Buyer,
        withBuyerPrice: boolean,
        visibilityBuyer?: Buyer,
    ): Promise<ProductVariantOffer[]> {
        // Buyer visibility hides every offer of the variant, or none
        if (
            (await this.storeEnabledChecker.getCatalogGateReason(ctx, variant)) ||
            !(await this.buyerVisibilityService.isVisibleToBuyer(ctx, variant.id, { buyer: visibilityBuyer }))
        ) {
            return [];
        }
        const shopVariant = await this.getVariantWithPrices(ctx, variant);
        const catalogOffers = await this.productPriceApplicator.getCatalogOffers(ctx, shopVariant);
        if (!catalogOffers) {
            return [];
        }
        const sources: Array<{ sellerId: ID | null; listingId: ID | null }> = [];
        if (await this.isAvailableInActiveStore(ctx, variant)) {
            sources.push({
                sellerId: null,
                listingId: await this.getShopListingLoader(ctx).load(variant.id),
            });
        }
        for (const { sellerId, listingId } of catalogOffers.sellers.values()) {
            sources.push({ sellerId, listingId });
        }
        return Promise.all(
            sources.map(async ({ sellerId, listingId }) => {
                const { offerVariant, buyerPrice, saleableStock, purchasable } = await this.checkOffer(
                    ctx,
                    variant,
                    sellerId,
                    buyer,
                );
                return {
                    sellerId,
                    listingId,
                    price: offerVariant.price,
                    priceWithTax: offerVariant.priceWithTax,
                    saleableStock,
                    purchasable,
                    buyerPrice:
                        withBuyerPrice && buyerPrice
                            ? { price: buyerPrice.price, priceWithTax: buyerPrice.priceWithTax }
                            : undefined,
                };
            }),
        );
    }

    /**
     * Evaluates one authorized batch. Check listing, assortment and visibility once per variant
     * before pricing any quantity. In particular, a missing catalog price at one unit does not
     * preclude a price at the selected tier.
     *
     * @internal
     */
    async previewOffers(
        ctx: PricePreviewContext,
        items: Array<{ variant: ProductVariant; quantity: number }>,
        buyer: Buyer,
    ): Promise<Array<{ purchasable: PurchasableStatus; buyerPrice?: BuyerPriceResult } | undefined>> {
        const { sellerId } = ctx.overlay;
        const variants = new Map(items.map(({ variant }) => [String(variant.id), variant]));
        const reasons = new Map<string, NotPurchasableCause>();
        await Promise.all(
            [...variants].map(async ([id, variant]) => {
                const reason = await this.getListingGateReason(ctx, variant, sellerId);
                if (reason) {
                    reasons.set(id, reason);
                }
            }),
        );
        const eligible = [...variants.values()].filter(v => !reasons.has(String(v.id))).map(v => v.id);
        if (eligible.length && this.buyerVisibilityService.hasStrategies()) {
            const visible = await this.buyerVisibilityService.isVisible(ctx, eligible, { buyer });
            const visibleIds = new Set(visible.map(String));
            for (const id of eligible) {
                if (!visibleIds.has(String(id))) {
                    reasons.set(String(id), 'NOT_VISIBLE_TO_BUYER');
                }
            }
        }
        return Promise.all(
            items.map(async ({ variant, quantity }) => {
                const reason = reasons.get(String(variant.id));
                if (reason) {
                    return { purchasable: { isPurchasable: false, reason } };
                }
                try {
                    const { purchasable, buyerPrice } = await this.checkOffer(
                        ctx,
                        variant,
                        sellerId,
                        buyer,
                        undefined,
                        quantity,
                    );
                    return { purchasable, buyerPrice };
                } catch (e) {
                    if (e instanceof PreviewTaxUnavailableError) {
                        return undefined;
                    }
                    throw e;
                }
            }),
        );
    }

    /**
     * Whether the buyer can buy an offer of a variant which the Store or Seller offers in the
     * request's Market and SalesChannel, and, if not, the first reason: `PRICE_MISSING` or
     * `PRICE_ON_REQUEST` when the strategy gives no buyer price, then `OUT_OF_STOCK`. Used for the
     * shop's purchasable status and for each offer, so both check in the same order. The stock
     * reservations of `orderId` do not count against the stock.
     */
    private async checkOffer(
        ctx: RequestContext,
        variant: ProductVariant,
        sellerId: ID | null,
        buyer: Buyer,
        orderId: ID | undefined = ctx.session?.activeOrderId,
        quantity = 1,
    ): Promise<{
        offerVariant: ProductVariant;
        buyerPrice?: BuyerPriceResult;
        saleableStock: number;
        purchasable: PurchasableStatus;
    }> {
        const shopVariant = await this.getVariantWithPrices(ctx, variant);
        const offerVariant =
            sellerId == null
                ? shopVariant
                : await this.productPriceApplicator.copyWithOfferPrice(ctx, shopVariant, sellerId);
        // StockLevelService.getAvailableStock() reads through its stock level DataLoader, so the
        // variants of the same tick load their stock levels in one query
        const [buyerPrice, saleableStock] = await Promise.all([
            this.runBuyerPriceStrategy(ctx, variant, { quantity, buyer, sellerId }),
            this.getSaleableStockLevel(ctx, offerVariant, { sellerId, orderId }),
        ]);
        // A variant with no price at all in the Store is NOT_LISTED (see StoreEnabledChecker), so
        // no catalog price here means none in the currency of the context. A buyer price makes the
        // offer purchasable also without a catalog price: the strategy may price it on its own.
        const reason: NotPurchasableCause | undefined = !buyerPrice
            ? offerVariant.listPrice == null
                ? 'PRICE_MISSING'
                : 'PRICE_ON_REQUEST'
            : saleableStock <= 0 || (quantity > 1 && saleableStock < quantity)
              ? 'OUT_OF_STOCK'
              : undefined;
        return {
            offerVariant,
            buyerPrice,
            saleableStock,
            purchasable: reason ? { isPurchasable: false, reason } : { isPurchasable: true },
        };
    }

    /**
     * The id of the shop's own Listing of each variant in the Store, or `null` when the Store lists
     * it without a row. Batches the variants of one tick into one query, and is not memoized, like
     * the stock level loader.
     */
    private getShopListingLoader(ctx: RequestContext): DataLoader<ID, ID | null> {
        return this.requestCache.get(
            ctx,
            'ProductVariantService.shopListingIds',
            () =>
                new DataLoader<ID, ID | null>(
                    async ids => {
                        const listings = await this.connection.getRepository(ctx, Listing).find({
                            where: {
                                productVariantId: In(ids as ID[]),
                                storeId: ctx.storeId,
                                sellerId: IsNull(),
                            },
                            select: { id: true, productVariantId: true },
                        });
                        return ids.map(
                            id => listings.find(l => idsAreEqual(l.productVariantId, id))?.id ?? null,
                        );
                    },
                    { cache: false },
                ),
        );
    }

    /**
     * The listing and catalog gates of `getOfferGateReason()`, without buyer visibility, which
     * `previewOffers()` checks for a batch of variants at once.
     */
    private async getListingGateReason(
        ctx: RequestContext,
        variant: ProductVariant,
        sellerId: ID | null,
        allowDisabled = false,
    ): Promise<NotPurchasableCause | undefined> {
        // Without an active Store (for example a Seller-only context), there is no Store to buy in.
        if (!ctx.store) {
            return 'NOT_LISTED';
        }
        // A Seller's offer is listed by the Seller's own Listing in the Store, whatever the shop's
        const overlay = previewOverlayOf(ctx);
        const listed =
            sellerId == null
                ? allowDisabled || (await this.isAvailableInActiveStore(ctx, variant))
                : overlay
                  ? overlay.isSellerOfferListed(variant.id)
                  : await this.listingService.isSellerOfferListed(ctx, {
                        productVariantId: variant.id,
                        storeId: ctx.storeId,
                        sellerId,
                    });
        return listed ? this.storeEnabledChecker.getCatalogGateReason(ctx, variant) : 'NOT_LISTED';
    }

    private async findPurchasableStatus(
        ctx: RequestContext,
        variant: ProductVariant,
        options: { buyer: Buyer; explicitBuyer: boolean; sellerId: ID | null; orderId?: ID; fresh?: boolean },
    ): Promise<PurchasableStatus> {
        const { buyer, explicitBuyer, sellerId, orderId } = options;
        const gateReason = await this.findOfferGateReason(ctx, variant, options);
        if (gateReason === 'NOT_VISIBLE_TO_BUYER' && explicitBuyer && ctx.apiType !== 'shop') {
            const detail = await this.buyerVisibilityService.explain(ctx, variant.id, {
                buyer,
                fresh: options.fresh,
            });
            return { isPurchasable: false, reason: gateReason, ...(detail != null ? { detail } : {}) };
        }
        if (gateReason) {
            return { isPurchasable: false, reason: gateReason };
        }
        return (await this.checkOffer(ctx, variant, sellerId, buyer, orderId)).purchasable;
    }

    private async findOfferGateReason(
        ctx: RequestContext,
        variant: ProductVariant,
        options: {
            buyer: Buyer;
            explicitBuyer: boolean;
            sellerId: ID | null;
            fresh?: boolean;
            allowDisabled?: boolean;
        },
    ): Promise<NotPurchasableCause | undefined> {
        const { buyer, explicitBuyer, sellerId } = options;
        const listingReason = await this.getListingGateReason(ctx, variant, sellerId, options.allowDisabled);
        if (listingReason) {
            return listingReason;
        }
        // Buyer visibility is per variant, so it hides every offer of the variant or none
        if ((explicitBuyer || ctx.apiType === 'shop') && this.buyerVisibilityService.hasStrategies()) {
            const [visible] = await this.buyerVisibilityService.isVisible(ctx, [variant.id], {
                buyer,
                fresh: options.fresh,
            });
            if (visible == null) {
                return 'NOT_VISIBLE_TO_BUYER';
            }
        }
        return undefined;
    }

    /**
     * @description
     * Calculates the unit price of an OrderLine with the configured {@link ProductVariantBuyerPriceStrategy},
     * for a buyer of the Order. The {@link DefaultOrderItemPriceCalculationStrategy} uses this method.
     * A custom {@link OrderItemPriceCalculationStrategy} that replaces the default calls it too, so that the
     * cart and the Shop API `buyerPrice` and `buyerPrices` queries use the same strategy and the same buyer.
     *
     * The `productVariant` must have the Store price and tax applied, as the
     * OrderItemPriceCalculationStrategy receives it. The strategy receives the `buyer` option, or else the
     * Buyer of the Customer of the Order, and the OrderLine custom fields as the `data` argument. It
     * receives a copy of the variant and a shallow copy of the custom fields, so the given objects do not
     * change. The result includes the `metadata` of the strategy.
     *
     * If the strategy gives no price for this buyer, this method throws an {@link UnpurchasableVariantError}:
     * its reason is `PRICE_MISSING` when the variant has a price in the Store but not in the active
     * currency (its `listPrice` is `null`), and `PRICE_ON_REQUEST` otherwise. Then Vendure does not add a new OrderLine, and an
     * OrderLine that is already in the Order keeps its current price.
     *
     * @since 4.0.0
     */
    async calculateBuyerPriceForOrder(
        ctx: RequestContext,
        productVariant: ProductVariant,
        order: Order,
        options: BuyerPriceForOrderOptions,
    ): Promise<PriceCalculationResult> {
        const {
            quantity,
            orderLineCustomFields,
            buyer = this.buyerIdentityService.forCustomer(ctx, order.customerId),
            sellerId = null,
        } = options;
        const { productVariantBuyerPriceStrategy } = this.configService.catalogOptions;
        const result = await productVariantBuyerPriceStrategy.calculateUnitPrice(
            ctx,
            new ProductVariant(productVariant),
            {
                quantity,
                data: { ...orderLineCustomFields },
                buyer,
                order,
                sellerId,
            },
        );
        if (!result) {
            throw new UnpurchasableVariantError(
                productVariant.id,
                productVariant.listPrice == null ? 'PRICE_MISSING' : 'PRICE_ON_REQUEST',
            );
        }
        return result;
    }

    /**
     * The variant and its Product must be available in the active Store, as for `addItemToOrder`.
     * The Product check runs once for each Product and request.
     */
    private async isAvailableInActiveStore(ctx: RequestContext, variant: ProductVariant): Promise<boolean> {
        const [variantEnabled, productEnabled] = await Promise.all([
            this.storeEnabledChecker.isEnabled(ctx, ProductVariant, variant),
            this.requestCache.get(
                ctx,
                `ProductVariantService.productEnabled(${variant.productId})`,
                async () => {
                    const product =
                        variant.product ??
                        (await this.connection.getRepository(ctx, Product).findOne({
                            where: { id: variant.productId },
                            select: { id: true, enabled: true },
                            loadEagerRelations: false,
                        }));
                    return !!product && this.storeEnabledChecker.isEnabled(ctx, Product, product);
                },
            ),
        ]);
        return variantEnabled && productEnabled;
    }

    /**
     * Applies the Store price and tax to the variant once for each request.
     */
    private getVariantWithPrices(ctx: RequestContext, variant: ProductVariant): Promise<ProductVariant> {
        const cacheKey = `hydrate-variant-price-fields-${variant.id}`;
        let populatePricesPromise = this.requestCache.get<Promise<ProductVariant>>(ctx, cacheKey);

        if (!populatePricesPromise) {
            // eslint-disable-next-line @typescript-eslint/no-misused-promises
            populatePricesPromise = new Promise(async (resolve, reject) => {
                try {
                    if (!variant.taxCategory) {
                        const variantWithTaxCategory = await this.connection.getEntityOrThrow(
                            ctx,
                            ProductVariant,
                            variant.id,
                            { relations: ['taxCategory'], includeSoftDeleted: true },
                        );
                        variant.taxCategory = variantWithTaxCategory.taxCategory;
                    }
                    resolve(await this.applyStorePriceAndTax(variant, ctx));
                } catch (e: any) {
                    reject(e);
                }
            });
            this.requestCache.set(ctx, cacheKey, populatePricesPromise);
        }
        return populatePricesPromise;
    }

    /**
     * @description
     * Given an array of ProductVariants from the database, this method will apply the correct price and tax
     * and translate each item.
     */
    private async applyPricesAndTranslateVariants(
        ctx: RequestContext,
        variants: ProductVariant[],
    ): Promise<Array<Translated<ProductVariant>>> {
        return await Promise.all(
            variants.map(async variant => {
                const variantWithPrices = await this.applyStorePriceAndTax(variant, ctx);
                return this.translator.translate(variantWithPrices, ctx, [
                    'options',
                    'facetValues',
                    ['facetValues', 'facet'],
                ]);
            }),
        );
    }

    /**
     * @description
     * Loads the Store prices of the given ProductVariants in one query. Call it before pricing
     * variants one after another with `applyStorePriceAndTax()`, e.g. in a loop which awaits each
     * one. See {@link ProductPriceApplicator.preloadStorePrices}.
     *
     * @since 4.0.0
     */
    preloadStorePrices(ctx: RequestContext, variants: ProductVariant[]): Promise<void> {
        return this.productPriceApplicator.preloadStorePrices(ctx, variants);
    }

    /**
     * @description
     * Populates the `price` field with the price for the specified store. The price fields are
     * `null` when the variant has no price, see {@link ProductPriceApplicator}.
     */
    async applyStorePriceAndTax(
        variant: ProductVariant,
        ctx: RequestContext,
        order?: Order,
    ): Promise<ProductVariant> {
        return this.productPriceApplicator.applyStorePriceAndTax(variant, ctx, order);
    }

    /**
     * @description
     * Returns the variant with the price and tax of an offer applied: the {@link Seller}'s offer,
     * priced from the Seller's own lists, or with a `sellerId` of `null` the shop's own offer, as
     * `applyStorePriceAndTax()` gives it. An OrderLine is priced with the offer of its Seller.
     *
     * @since 4.0.0
     */
    async applyOfferPriceAndTax(
        variant: ProductVariant,
        ctx: RequestContext,
        sellerId: ID | null,
        order?: Order,
    ): Promise<ProductVariant> {
        const shopVariant = await this.applyStorePriceAndTax(variant, ctx, order);
        return sellerId == null
            ? shopVariant
            : this.productPriceApplicator.copyWithOfferPrice(ctx, shopVariant, sellerId, order);
    }

    /**
     * @description
     * Gives the ProductVariants the shop's Listing in the Store, with their Products, and their
     * base prices in the Store's base lists (times `priceFactor`). `status` lists or pauses the
     * Listings. The variants must be readable in the context; those which are not
     * are ignored. It checks no permission: the caller must have checked the `UpdateCatalog` or
     * `UpdateProduct` permission in the Store.
     *
     * @internal
     */
    async assignVariantsToStore(
        ctx: RequestContext,
        productVariantIds: ID[],
        store: Store,
        options: {
            priceFactor?: number | null;
            status?: StoreListingStatus.LISTED | StoreListingStatus.PAUSED | null;
        } = {},
    ): Promise<Array<Translated<ProductVariant>>> {
        await this.storeEnabledChecker.assertNotSellerOwned(ctx, ProductVariant, productVariantIds);
        return this.assignVariantsToStoreUnchecked(ctx, productVariantIds, store, options);
    }

    /**
     * Adds the variants to the Store, as {@link ProductVariantService.assignVariantsToStore} does,
     * without checking that they are not a Seller's. The caller has already checked that the user
     * may do it.
     *
     * When `createSingle()` sets `skipPriceCopy` to `true`, this method returns an empty array.
     * `create()` loads the variants after all listings are in place.
     */
    private async assignVariantsToStoreUnchecked(
        ctx: RequestContext,
        productVariantIds: ID[],
        store: Store,
        input: {
            priceFactor?: number | null;
            status?: StoreListingStatus.LISTED | StoreListingStatus.PAUSED | null;
        },
        // The variants are being created: their ListingEvents have `variantCreated` and no status before
        options: { created?: boolean; skipPriceCopy?: boolean } = {},
    ): Promise<Array<Translated<ProductVariant>>> {
        // Source entities must be readable in the context (GHSA-422x-jq57-j238).
        const variants = await findInCatalogOfRead(ctx, this.connection, ProductVariant, productVariantIds, {
            relations: { taxCategory: true, assets: true, options: { group: true } },
        });
        const priceFactor = input.priceFactor != null ? input.priceFactor : 1;
        // Assigning a variant also assigns its Product, so the Product's slug must be free there.
        await this.slugValidator.assertNoConflictsInStore(
            ctx,
            ProductTranslation,
            unique(variants.filter(v => !v.deletedAt).map(v => v.productId)),
            store.id,
        );
        const assignedVariantIds: ID[] = [];
        const statusChanges = await this.trackListingStatus(ctx, variants, store);
        const targetStoreId = store.id;
        const pricing = options.skipPriceCopy ? undefined : await this.preparePriceCopy(ctx, store, variants);
        for (const variant of variants) {
            if (variant.deletedAt) {
                continue;
            }
            if (pricing) {
                await this.applyStorePriceAndTax(variant, pricing.priceCtx);
            }
            await this.storeAssignmentService.assignRowsToStores(ctx, Product, variant.productId, [
                targetStoreId,
            ]);
            await this.storeAssignmentService.assignRowsToStores(ctx, ProductVariant, variant.id, [
                targetStoreId,
            ]);
            assignedVariantIds.push(variant.id);
            if (!pricing) {
                continue;
            }
            const { basePrices, targetMarkets, priceCtx } = pricing;
            const prices = basePrices.get(String(variant.id)) ?? [];
            for (const [index, market] of targetMarkets.entries()) {
                // The default Market (first) takes the variant's price in the context, or its first
                // base price; the others only a base price in their own currency
                const price =
                    index === 0
                        ? ((market.pricesIncludeTax ? variant.priceWithTax : variant.price) ??
                          this.basePriceInTaxBasis(priceCtx, variant, prices, market, true))
                        : this.basePriceInTaxBasis(priceCtx, variant, prices, market, false);
                // A variant with no price here is assigned without a price, not with a price of 0
                if (price != null) {
                    await this.basePriceService.setPrice(
                        ctx,
                        variant.id,
                        { price: roundMoney(price * priceFactor), currencyCode: market.currencyCode },
                        targetStoreId,
                    );
                }
            }
        }
        // Assigning a variant which was removed from a Store that lists it without a row puts it back
        // on sale there (see StoreAssignmentService.relistInStore). Then one update for all
        // variants, after assignToChannels() has copied the data of the existing assignments, so
        // that an explicit `status` wins.
        await this.storeAssignmentService.relistInStore(ctx, ProductVariant, assignedVariantIds, store.id);
        await this.storeEnabledChecker.updateStoreListingStatus(
            ctx,
            ProductVariant,
            assignedVariantIds,
            input.status,
            targetStoreId,
        );
        // Seed a StockLevel for each of the target Store's stock locations so that its inventory is
        // usable immediately; otherwise the Store-filtered `stockLevels` field resolves to `[]` in
        // the Store until stock is first adjusted there.
        await this.ensureStockLevelsForStore(ctx, assignedVariantIds, targetStoreId);
        // Avoid pricing the variant again for a skipped copy. create() loads the batch after all listings.
        const result = options.skipPriceCopy
            ? []
            : await this.findByIds(
                  ctx,
                  variants.map(v => v.id),
              );
        await this.publishListingEvents(ctx, store, variants, await statusChanges(), !!options.created);
        return result;
    }

    private async preparePriceCopy(ctx: RequestContext, store: Store, variants: ProductVariant[]) {
        await this.productPriceApplicator.preloadStorePrices(ctx, variants);
        // The target Store sells in the currencies of its Markets, each with its tax basis
        const targetMarkets = await this.marketPerCurrency(ctx, store);
        // A Store's product has no price in a global context, so its owner's base price is copied
        const basePrices = await this.basePriceService.getPrices(
            ctx,
            variants.map(v => v.id),
        );
        // A global context has no Market, so no tax rate: the variants are priced in the target Store
        const priceCtx =
            ctx.isGlobal && !ctx.market ? await this.requestContextService.forStore(ctx, store.id) : ctx;
        return { basePrices, targetMarkets, priceCtx };
    }

    /**
     * The base price of the variant in the target Market's currency, or with `orFirst` else its
     * first base price, converted to the target's tax basis with the variant's tax rate in the
     * context.
     */
    private basePriceInTaxBasis(
        ctx: RequestContext,
        variant: ProductVariant,
        prices: BasePrice[],
        target: Pick<Market, 'currencyCode' | 'pricesIncludeTax'>,
        orFirst: boolean,
    ): number | undefined {
        const base =
            prices.find(p => p.currencyCode === target.currencyCode) ?? (orFirst ? prices[0] : undefined);
        if (!base) {
            return undefined;
        }
        // A list without a setting has the tax basis of the Market it is read in
        const includesTax = base.entry.priceList.pricesIncludeTax ?? ctx.market?.pricesIncludeTax ?? false;
        if (includesTax === target.pricesIncludeTax) {
            return base.price;
        }
        return roundMoney(
            includesTax
                ? variant.taxRateApplied.netPriceOf(base.price)
                : variant.taxRateApplied.grossPriceOf(base.price),
        );
    }

    /**
     * One Market of the Store per currency, which decides the tax basis of its base list: the
     * default Market first, then the first Market (by id) of each other currency.
     */
    private async marketPerCurrency(ctx: RequestContext, store: Store): Promise<Market[]> {
        const markets = await this.storeService.getStoreMarkets(ctx, store.id);
        const defaultMarket = markets.find(m => idsAreEqual(m.id, store.defaultMarketId));
        const result = defaultMarket ? [defaultMarket] : [];
        for (const market of markets) {
            if (!result.some(m => m.currencyCode === market.currencyCode)) {
                result.push(market);
            }
        }
        return result;
    }

    /**
     * Reads the shop's Listing of each variant in the Store, and returns a function which reads it
     * again after a change. That resolves to the status of each variant before and after, and the
     * Listing row: the one after the change, or the deleted one.
     */
    private async trackListingStatus(
        ctx: RequestContext,
        variants: ProductVariant[],
        store: Store,
    ): Promise<() => Promise<ShopListingChanges>> {
        const ids = variants.map(v => v.id);
        const rowsBefore = await this.storeAssignmentService.getAssignments<Listing>(
            ctx,
            ProductVariant,
            ids,
            store.id,
        );
        const statusChanges = await this.storeAssignmentService.trackListedValues<ListingStatus>(
            ctx,
            ProductVariant,
            ids,
            store.id,
        );
        return async () => {
            const statusOf = await statusChanges();
            const rowsAfter = await this.storeAssignmentService.getAssignments<Listing>(
                ctx,
                ProductVariant,
                ids,
                store.id,
            );
            return {
                statusOf,
                rowOf: variantId => rowsAfter.get(String(variantId)) ?? rowsBefore.get(String(variantId)),
            };
        };
    }

    /**
     * Runs the change and publishes a {@link ListingEvent} for each variant in each of the Stores,
     * with the status of its shop Listing before and after. For a variant that is `created` in the
     * change, the status before is `null` in every Store.
     */
    private async withListingEvents(
        ctx: RequestContext,
        variants: ProductVariant[],
        storeIds: ID[],
        change: () => Promise<unknown>,
        options: { created?: boolean } = {},
    ) {
        const trackers = [];
        for (const storeId of storeIds) {
            const store = await this.connection.getEntityOrThrow(ctx, Store, storeId);
            trackers.push({ store, statusChanges: await this.trackListingStatus(ctx, variants, store) });
        }
        await change();
        for (const { store, statusChanges } of trackers) {
            await this.publishListingEvents(ctx, store, variants, await statusChanges(), !!options.created);
        }
    }

    // Published at the latest possible stage to decrease the chance of race conditions whereby an
    // event listener triggers a query which does not yet have access to the changes within the
    // current transaction.
    private async publishListingEvents(
        ctx: RequestContext,
        store: Store,
        variants: ProductVariant[],
        { statusOf, rowOf }: ShopListingChanges,
        variantCreated = false,
    ) {
        for (const variant of variants) {
            const changed = statusOf(variant.id);
            // A new variant had no status before, also where a Store lists it without a row
            const status = variantCreated ? { before: null, after: changed.after } : changed;
            // A variant the Store lists without a row has an unsaved Listing
            const listing =
                rowOf(variant.id) ??
                new Listing({
                    productVariantId: variant.id,
                    storeId: store.id,
                    sellerId: null,
                    status: status.after ?? status.before ?? undefined,
                });
            // The shop's own Listing: ListingService publishes the events of Sellers' Listings
            await this.eventBus.publish(
                new ListingEvent(ctx, listing, variant, store, null, status, variantCreated),
            );
        }
    }

    /**
     * Ensures a `stockOnHand: 0` StockLevel exists for each given variant at every StockLocation of
     * the given Store: those it owns or is assigned to. Idempotent, batched and concurrency-safe: it issues a single bulk insert
     * with `orIgnore()`, so rows that already exist (unique productVariantId + stockLocationId) are
     * skipped at the DB level and never overwritten — even under concurrent assignment/create requests.
     */
    private async ensureStockLevelsForStore(
        ctx: RequestContext,
        variantIds: ID[],
        storeId: ID,
    ): Promise<void> {
        if (variantIds.length === 0) {
            return;
        }
        const stockLocationIds = await this.stockLocationService.getStoreStockLocationIds(ctx, storeId);
        if (stockLocationIds.length === 0) {
            return;
        }
        const newStockLevels = variantIds.flatMap(productVariantId =>
            stockLocationIds.map(stockLocationId => ({
                productVariantId,
                stockLocationId,
                stockOnHand: 0,
                stockAllocated: 0,
            })),
        );
        await this.connection
            .getRepository(ctx, StockLevel)
            .createQueryBuilder()
            .insert()
            .values(newStockLevels)
            // Fix for MySQL and MariaDB < 10.5: updateEntity(false) prevents TypeORM from using the
            // RETURNING clause after the INSERT IGNORE, where an ignored-duplicate row reports
            // insertId 0 and the re-select would otherwise throw. The seeded ids are never used here.
            .updateEntity(false)
            .orIgnore()
            .execute();
    }

    /**
     * @description
     * Lists or pauses the shop's Listing of ProductVariants which are in the Store. A variant the Store lists without a Listing gets one. It
     * publishes a {@link ListingEvent} for each variant. Requires the `UpdateCatalog` or
     * `UpdateProduct` permission in the Store. The variants must be visible in the context; those
     * which are not are ignored. Use `assignProductVariantsToChannel()` for variants not yet in the
     * Store.
     *
     * @since 4.0.0
     */
    async setStoreListingStatus(
        ctx: RequestContext,
        productVariantIds: ID[],
        storeId: ID,
        status: StoreListingStatus.LISTED | StoreListingStatus.PAUSED,
    ) {
        const hasPermission = await this.roleService.userHasPermissionsFresh(
            ctx,
            [Permission.UpdateCatalog, Permission.UpdateProduct],
            { kind: 'store', storeId },
        );
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        // Source entities must be readable in the context (GHSA-422x-jq57-j238).
        const variants = await findInCatalogOfRead(ctx, this.connection, ProductVariant, productVariantIds, {
            loadEagerRelations: false,
        });
        if (!variants.length) {
            return;
        }
        await this.withListingEvents(ctx, variants, [storeId], () =>
            this.storeEnabledChecker.updateStoreListingStatus(
                ctx,
                ProductVariant,
                variants.map(v => v.id),
                status,
                storeId,
            ),
        );
    }

    /**
     * Removes the shop's Listing of the given ProductVariants from the Store. The caller must have
     * established that it may act on these variants: this method does not check permissions and
     * does not scope the variants to the context. `ProductService.removeProductsFromStore()` calls
     * it with the variants of a Product it has already read in the context, so that the cascade
     * removes every variant of that Product, including one which the context does not read itself.
     *
     * @internal
     */
    async removeVariantsFromStore(
        ctx: RequestContext,
        variants: ProductVariant[],
        store: Store,
    ): Promise<Array<Translated<ProductVariant>>> {
        const storeId = store.id;
        const statusChanges = await this.trackListingStatus(ctx, variants, store);
        // A Store which lists a variant without a row keeps it as a paused member: see
        // StoreAssignmentService.removeRowsFromStores(). It keeps its base price there, so that
        // assigning it again puts it back on sale at that price.
        const implicitMembers = await this.storeAssignmentService.getStoreIdsWithImplicitMembership(
            ctx,
            ProductVariant,
            variants.map(v => v.id),
            [storeId],
        );
        for (const variant of variants) {
            await this.storeAssignmentService.removeRowsFromStores(ctx, ProductVariant, variant.id, [
                storeId,
            ]);
            if (!implicitMembers.get(String(variant.id))?.length) {
                await this.basePriceService.deleteStorePrices(ctx, [variant.id], storeId);
            }
            // If none of the Product's variants has a Listing in the Store any more, remove the Product
            // from the Store
            const productHasListings = await this.storeAssignmentService.hasRowsInScope(
                ctx,
                ProductVariant,
                { productId: variant.productId },
                store.id,
            );
            if (!productHasListings) {
                // A Store which lists the Product without a row keeps it listed, without variants to
                // buy, as it does before it prices them. So its row is left alone there, and assigning
                // the variants again makes it purchasable. Removing the Product itself takes it off sale.
                const implicit = await this.storeAssignmentService.getStoreIdsWithImplicitMembership(
                    ctx,
                    Product,
                    [variant.productId],
                    [storeId],
                );
                if (!implicit.get(String(variant.productId))?.length) {
                    await this.storeAssignmentService.removeRowsFromStores(ctx, Product, variant.productId, [
                        storeId,
                    ]);
                }
            }
        }
        const result = await this.findByIds(
            ctx,
            variants.map(v => v.id),
        );
        await this.publishListingEvents(ctx, store, variants, await statusChanges());
        return result;
    }

    private async getProductOwner(ctx: RequestContext, productId: ID): Promise<Product> {
        const product = await this.connection.getRepository(ctx, Product).findOne({
            where: { id: productId },
            select: { id: true, ownerStoreId: true, ownerSellerId: true },
            loadEagerRelations: false,
        });
        if (!product) {
            throw new EntityNotFoundError('Product', productId);
        }
        return product;
    }

    private async assertCanEditProducts(ctx: RequestContext, productIds: ID[], permissions: Permission[]) {
        for (const productId of productIds) {
            const product = await this.getProductOwner(ctx, productId);
            await this.ownerAccessChecker.assertCanEdit(ctx, product, permissions);
        }
    }

    /**
     * A SKU is unique per owner: among the variants of global Products, and among those of each
     * Store's and each Seller's Products.
     */
    private async assertSkuIsUnused(ctx: RequestContext, productId: ID, sku: string, variantId?: ID) {
        const owner = await this.getProductOwner(ctx, productId);
        if ((await this.findTakenSkus(ctx, owner, [sku], variantId)).length) {
            throw new UserInputError('error.sku-already-in-use', { sku });
        }
    }

    /**
     * Returns those of the SKUs which a non-deleted variant of a Product with the same owner uses,
     * as they are stored. An empty SKU is never taken. Imports through the FastImporterService are
     * not checked.
     *
     * @internal
     */
    async findTakenSkus(
        ctx: RequestContext,
        owner: Pick<Product, 'ownerStoreId' | 'ownerSellerId'>,
        skus: string[],
        excludeVariantId?: ID,
    ): Promise<string[]> {
        const candidates = skus.filter(sku => !!sku);
        if (!candidates.length) {
            return [];
        }
        const qb = this.connection
            .getRepository(ctx, ProductVariant)
            .createQueryBuilder('variant')
            .innerJoin('variant.product', 'product')
            .select('variant.sku', 'sku')
            .where('variant.sku IN (:...candidates)', { candidates })
            .andWhere('variant.deletedAt IS NULL')
            .andWhere('product.deletedAt IS NULL');
        for (const column of ['ownerStoreId', 'ownerSellerId'] as const) {
            if (owner[column] == null) {
                qb.andWhere(`product.${column} IS NULL`);
            } else {
                qb.andWhere(`product.${column} = :${column}`, { [column]: owner[column] });
            }
        }
        if (excludeVariantId != null) {
            qb.andWhere('variant.id != :excludeVariantId', { excludeVariantId });
        }
        const rows: Array<{ sku: string }> = await qb.getRawMany();
        return rows.map(row => row.sku);
    }

    /**
     * Checks that the given option ids name exactly one option from each of the Product's
     * option groups.
     */
    private async validateVariantOptionIds(ctx: RequestContext, productId: ID, optionIds: ID[]) {
        // this could be done with fewer queries but depending on the data, node will crash
        // https://github.com/vendurehq/vendure/issues/328
        const optionGroups = (
            await this.connection.getEntityOrThrow(ctx, Product, productId, {
                storeId: getReadScope(ctx).catalogStoreId,
                relations: ['optionGroups', 'optionGroups.options'],
                loadEagerRelations: false,
            })
        ).optionGroups;

        const activeOptions = optionGroups && optionGroups.filter(group => !group.deletedAt);

        if (optionIds.length !== activeOptions.length) {
            this.throwIncompatibleOptionsError(optionGroups);
        }
        if (
            !samplesEach(
                optionIds,
                activeOptions.map(g => g.options.filter(o => !o.deletedAt).map(o => o.id)),
            )
        ) {
            this.throwIncompatibleOptionsError(optionGroups);
        }
    }

    /**
     * Ensures that no other ProductVariant of the Product already holds the given combination
     * of options. Call this only after {@link validateVariantOptionIds}, which is what makes an
     * empty list mean the Product has no option groups rather than a malformed input.
     */
    private async assertOptionCombinationIsUnused(ctx: RequestContext, productId: ID, optionIds: ID[]) {
        if (optionIds.length === 0) return;

        const product = await this.connection.getEntityOrThrow(ctx, Product, productId, {
            storeId: getReadScope(ctx).catalogStoreId,
            relations: ['variants', 'variants.options'],
            loadEagerRelations: true,
        });

        const inputOptionIds = this.sortJoin(optionIds, ',');

        product.variants
            .filter(v => !v.deletedAt)
            .forEach(variant => {
                const variantOptionIds = this.sortJoin(variant.options, ',', 'id');
                if (variantOptionIds === inputOptionIds) {
                    throw new UserInputError('error.product-variant-options-combination-already-exists', {
                        variantName: this.translator.translate(variant, ctx).name,
                    });
                }
            });
    }

    private throwIncompatibleOptionsError(optionGroups: ProductOptionGroup[]) {
        throw new UserInputError('error.product-variant-option-ids-not-compatible', {
            groupNames: this.sortJoin(optionGroups, ', ', 'code'),
        });
    }

    private sortJoin<T>(arr: T[], glue: string, prop?: keyof T): string {
        return arr
            .map(x => (prop ? x[prop] : x))
            .sort()
            .join(glue);
    }

    private async getTaxCategoryForNewVariant(
        ctx: RequestContext,
        taxCategoryId: ID | null | undefined,
    ): Promise<TaxCategory> {
        let taxCategory: TaxCategory;
        if (taxCategoryId) {
            taxCategory = await this.connection.getEntityOrThrow(ctx, TaxCategory, taxCategoryId);
        } else {
            const taxCategories = await this.taxCategoryService.findAll(ctx);
            taxCategory = taxCategories.items.find(t => t.isDefault === true) ?? taxCategories.items[0];
        }
        if (!taxCategory) {
            // there is no TaxCategory set up, so create a default
            taxCategory = await this.taxCategoryService.create(ctx, { name: 'Standard Tax' });
        }
        return taxCategory;
    }
}

/**
 * The shop's Listing of each variant before and after a change, from `trackListingStatus()`.
 */
interface ShopListingChanges {
    statusOf: (variantId: ID) => ListingStatusChange;
    rowOf: (variantId: ID) => Listing | undefined;
}
