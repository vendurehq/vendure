import { ID } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';
import ms from 'ms';
import { Subscription } from 'rxjs';
import { Brackets } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import type { CacheService } from '../../cache/cache.service';
import type { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { PUBLIC_BUYER_TARGET_TYPE } from '../../common/constants';
import { Injector } from '../../common/injector';
import { PriceCalculationResult } from '../../common/types/common-types';
import { Logger } from '../../config/logger/vendure-logger';
import type { TransactionalConnection } from '../../connection/transactional-connection';
import { PriceListTarget } from '../../entity/price-list/price-list-target.entity';
import type { PriceList } from '../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import type { EventBus } from '../../event-bus/event-bus';
import type {
    PriceListResolutionScope,
    PriceListResolvedPrice,
    PriceListResolver,
} from '../../service/helpers/price-list-resolver/price-list-resolver';
import { priceScopeOf } from '../../service/helpers/price-list-resolver/price-scope';
import {
    sellerPriceListCondition,
    storePriceListCondition,
} from '../../service/helpers/price-list/store-price-lists';
import type { ProductPriceApplicator } from '../../service/helpers/product-price-applicator/product-price-applicator';
import type { BuyerTargetService } from '../../service/services/buyer-target.service';

import type { BuyerTargetKey } from './buyer-target-strategy';
import {
    Buyer,
    ProductVariantBuyerPriceArgs,
    ProductVariantBuyerPriceStrategy,
} from './product-variant-buyer-price-strategy';

const TARGET_TYPES_CACHE_TAG = 'DefaultProductVariantBuyerPriceStrategy:targetTypes';
const TARGET_TYPES_CACHE_TTL = ms('1 minute');

/**
 * @description
 * The default {@link ProductVariantBuyerPriceStrategy} resolves a buyer's price from the Store's
 * {@link PriceList}s for the requested quantity. It includes PriceLists matching the target keys
 * returned by {@link BuyerTargetService} (the Customer, Customer groups, active SalesChannel, and
 * plugin targets). When no matching buyer-specific PriceList or quantity tier applies, it returns
 * the catalog price (`listPrice`). The result's `metadata` identifies the applied list as
 * `appliedPriceList: { id, code }`.
 *
 * For a Seller's offer (`sellerId`), the strategy resolves from the Seller's own PriceLists and
 * uses the Seller's base list.
 *
 * No database query runs for a quantity of 1 when no PriceList in the Store (or for the Seller)
 * targets a specific buyer. Active non-public target types are cached via {@link CacheService}
 * (invalidated on {@link PriceListEvent}, with a 1-minute TTL); use a shared {@link CacheStrategy}
 * (such as Redis) in multi-instance deployments so invalidations reach every instance immediately.
 * Otherwise, Vendure batches buyer price lookups within the same event-loop tick into a single
 * query.
 *
 * @docsCategory products & stock
 * @docsPage ProductVariantBuyerPriceStrategy
 * @since 4.0.0
 */
export class DefaultProductVariantBuyerPriceStrategy implements ProductVariantBuyerPriceStrategy {
    /** The price comes only from the PriceLists that apply. */
    readonly previewsPriceListChanges = true;
    private connection: TransactionalConnection;
    private cacheService: CacheService;
    private requestCache: RequestContextCacheService;
    private priceListResolver: PriceListResolver;
    private productPriceApplicator: ProductPriceApplicator;
    private buyerTargetService: BuyerTargetService;
    private priceListSubscription: Subscription | undefined;
    private cacheEpoch = 0;

    async init(injector: Injector) {
        // Dynamic import breaks a circular dependency with VendureConfig.
        const { TransactionalConnection } = await import('../../connection/transactional-connection.js');
        const { CacheService } = await import('../../cache/cache.service.js');
        const { RequestContextCacheService } = await import('../../cache/request-context-cache.service.js');
        const { PriceListResolver } =
            await import('../../service/helpers/price-list-resolver/price-list-resolver.js');
        const { ProductPriceApplicator } =
            await import('../../service/helpers/product-price-applicator/product-price-applicator.js');
        const { BuyerTargetService } = await import('../../service/services/buyer-target.service.js');
        const { EventBus } = await import('../../event-bus/event-bus.js');
        const { PriceListEvent } = await import('../../event-bus/events/price-list-event.js');
        this.connection = injector.get(TransactionalConnection);
        this.cacheService = injector.get(CacheService);
        this.requestCache = injector.get(RequestContextCacheService);
        this.priceListResolver = injector.get(PriceListResolver);
        this.productPriceApplicator = injector.get(ProductPriceApplicator);
        this.buyerTargetService = injector.get(BuyerTargetService);
        this.priceListSubscription = injector
            .get(EventBus)
            .ofType(PriceListEvent)
            .subscribe(event => {
                void this.invalidateTargetTypes(event.entity).catch(err => {
                    Logger.error(
                        `Failed to invalidate buyer price target type cache: ${String(err)}`,
                        'DefaultProductVariantBuyerPriceStrategy',
                    );
                });
            });
    }

    destroy() {
        this.priceListSubscription?.unsubscribe();
        this.priceListSubscription = undefined;
    }

    async calculateUnitPrice(
        ctx: RequestContext,
        productVariant: ProductVariant,
        { quantity: requestedQuantity, buyer, order, sellerId }: ProductVariantBuyerPriceArgs,
    ): Promise<PriceCalculationResult | undefined> {
        // An invalid quantity, which the caller rejects after pricing, is priced as a single unit
        const quantity = Number.isInteger(requestedQuantity) && requestedQuantity > 1 ? requestedQuantity : 1;
        const storeScope = priceScopeOf(ctx);
        if (!storeScope) {
            return undefined;
        }
        // A Seller's offer is priced from the Seller's lists only
        const scope: PriceListResolutionScope = { ...storeScope, sellerId: sellerId ?? null };
        const targetKeys = await this.getTargetKeys(ctx, scope, buyer);
        if (quantity === 1 && !targetKeys.length) {
            return this.catalogPrice(productVariant);
        }
        const resolved = await this.getBuyerPriceLoader(ctx, scope, targetKeys).load({
            productVariantId: productVariant.id,
            quantity,
        });
        if (!resolved) {
            return undefined;
        }
        const { priceListId, priceListCode } = resolved;
        // A new Market price in a buyer price preview has no list yet.
        const appliedPriceList =
            priceListId != null && priceListCode != null
                ? { id: priceListId, code: priceListCode }
                : undefined;
        const { price, priceIncludesTax } = await this.productPriceApplicator.calculateResolvedPrice(
            ctx,
            productVariant,
            resolved,
            order,
            sellerId,
        );
        return {
            price,
            priceIncludesTax,
            metadata: appliedPriceList ? { appliedPriceList } : undefined,
        };
    }

    private catalogPrice(productVariant: ProductVariant): PriceCalculationResult | undefined {
        if (productVariant.listPrice == null) {
            return undefined;
        }
        return {
            price: productVariant.listPrice,
            priceIncludesTax: productVariant.listPriceIncludesTax,
            metadata: productVariant.listPriceList
                ? { appliedPriceList: { ...productVariant.listPriceList } }
                : undefined,
        };
    }

    /**
     * The buyer's target keys which a list of the Store, or a global list, in the currency names.
     * The buyer's keys are only looked up when such a list targets anyone but the public.
     */
    private async getTargetKeys(
        ctx: RequestContext,
        scope: PriceListResolutionScope,
        buyer: Buyer,
    ): Promise<BuyerTargetKey[]> {
        const activeTypes = await this.getActiveNonPublicTargetTypes(ctx, scope);
        if (!activeTypes.length) {
            return [];
        }
        const activeTypeSet = new Set(activeTypes);
        const keys = await this.buyerTargetService.getTargetKeys(ctx, buyer);
        const candidateKeys = keys.filter(key => activeTypeSet.has(key.type));
        if (!candidateKeys.length) {
            return [];
        }
        return this.getMatchingTargetKeys(ctx, scope, candidateKeys);
    }

    /**
     * The distinct non-public target types in use by enabled lists of the Store (or Seller) in the
     * currency. Cached cross-request in `CacheService` and invalidated on `PriceListEvent`, so that
     * requests incur no database query when no non-public target type is active (or when the buyer
     * has no keys of an active type).
     */
    private getActiveNonPublicTargetTypes(
        ctx: RequestContext,
        scope: PriceListResolutionScope,
    ): Promise<string[]> {
        const cacheKey = `DefaultProductVariantBuyerPriceStrategy:targetTypes:${String(
            scope.storeId,
        )}:${String(scope.sellerId ?? '')}:${scope.currencyCode}`;
        return this.requestCache.get(ctx, cacheKey, async () => {
            const cached = await this.cacheService.get<string[]>(cacheKey);
            if (cached !== undefined) {
                return cached;
            }
            const epoch = this.cacheEpoch;
            const qb = this.connection
                .getRepository(ctx, PriceListTarget)
                .createQueryBuilder('target')
                .innerJoin('target.priceList', 'list')
                .select('target.type', 'type')
                .distinct(true)
                .where('target.type != :public', { public: PUBLIC_BUYER_TARGET_TYPE })
                .andWhere('list.currencyCode = :currencyCode', { currencyCode: scope.currencyCode });
            const rows = await (
                scope.sellerId != null
                    ? qb
                          .setParameter('listSellerId', scope.sellerId)
                          .andWhere(sellerPriceListCondition(qb, 'list', ':listSellerId'))
                    : qb.andWhere(storePriceListCondition(qb, 'list', scope.storeId))
            ).getRawMany<{ type: string }>();
            const types = rows.map(row => row.type);
            if (this.cacheEpoch === epoch) {
                const tags = [
                    TARGET_TYPES_CACHE_TAG,
                    scope.sellerId != null
                        ? `${TARGET_TYPES_CACHE_TAG}:seller:${String(scope.sellerId)}`
                        : `${TARGET_TYPES_CACHE_TAG}:store:${String(scope.storeId)}`,
                ];
                await this.cacheService.set(cacheKey, types, { tags, ttl: TARGET_TYPES_CACHE_TTL });
            }
            return types;
        });
    }

    /**
     * The subset of `candidateKeys` that actually match a target of an enabled list in `scope`.
     * Filters `price_list_target` directly by the buyer's resolved keys (using the `(type, targetId)`
     * index) instead of loading every non-public target of the Store. Validity and Markets are left
     * to the resolver.
     */
    private getMatchingTargetKeys(
        ctx: RequestContext,
        scope: PriceListResolutionScope,
        candidateKeys: BuyerTargetKey[],
    ): Promise<BuyerTargetKey[]> {
        const sortedKeys = candidateKeys.map(targetKeyString).sort((a, b) => a.localeCompare(b));
        const requestKey = [
            'DefaultProductVariantBuyerPriceStrategy.matchingTargets',
            String(scope.storeId),
            String(scope.sellerId ?? ''),
            scope.currencyCode,
            ...sortedKeys,
        ].join('\u0001');
        return this.requestCache.get(ctx, requestKey, async () => {
            const byType = new Map<string, string[]>();
            for (const key of candidateKeys) {
                const ids = byType.get(key.type);
                if (ids) {
                    if (!ids.includes(key.targetId)) {
                        ids.push(key.targetId);
                    }
                } else {
                    byType.set(key.type, [key.targetId]);
                }
            }
            const qb = this.connection
                .getRepository(ctx, PriceListTarget)
                .createQueryBuilder('target')
                .innerJoin('target.priceList', 'list')
                .select('target.type', 'type')
                .addSelect('target.targetId', 'targetId')
                .distinct(true)
                .where('list.currencyCode = :currencyCode', { currencyCode: scope.currencyCode })
                .andWhere(
                    new Brackets(where => {
                        let i = 0;
                        for (const [type, targetIds] of byType) {
                            const typeParam = `targetType${i}`;
                            const idsParam = `targetIds${i}`;
                            const clause = `target.type = :${typeParam} AND target.targetId IN (:...${idsParam})`;
                            if (i === 0) {
                                where.where(clause, { [typeParam]: type, [idsParam]: targetIds });
                            } else {
                                where.orWhere(clause, { [typeParam]: type, [idsParam]: targetIds });
                            }
                            i++;
                        }
                    }),
                );
            const rows = await (
                scope.sellerId != null
                    ? qb
                          .setParameter('listSellerId', scope.sellerId)
                          .andWhere(sellerPriceListCondition(qb, 'list', ':listSellerId'))
                    : qb.andWhere(storePriceListCondition(qb, 'list', scope.storeId))
            ).getRawMany<BuyerTargetKey>();
            const matched = new Set(rows.map(row => targetKeyString(row)));
            return candidateKeys.filter(key => matched.has(targetKeyString(key)));
        });
    }

    private invalidateTargetTypes(priceList: PriceList): Promise<void> {
        this.cacheEpoch++;
        const tag =
            priceList.ownerSellerId != null
                ? `${TARGET_TYPES_CACHE_TAG}:seller:${String(priceList.ownerSellerId)}`
                : priceList.ownerStoreId != null
                  ? `${TARGET_TYPES_CACHE_TAG}:store:${String(priceList.ownerStoreId)}`
                  : TARGET_TYPES_CACHE_TAG;
        return this.cacheService.invalidateTags([tag]);
    }

    /**
     * One loader per request, scope and set of target keys, so that the buyer prices of the lines
     * priced in one tick are resolved in one query. `cache: false`, as for the catalog prices.
     */
    private getBuyerPriceLoader(
        ctx: RequestContext,
        scope: PriceListResolutionScope,
        targetKeys: BuyerTargetKey[],
    ): DataLoader<{ productVariantId: ID; quantity: number }, PriceListResolvedPrice | undefined> {
        const key = [
            String(scope.storeId),
            String(scope.marketId),
            scope.currencyCode,
            String(scope.sellerId ?? ''),
            ...targetKeys.map(targetKeyString).sort((a, b) => a.localeCompare(b)),
        ].join('\u0001');
        return this.requestCache.get(
            ctx,
            `DefaultProductVariantBuyerPriceStrategy.prices.${key}`,
            () =>
                new DataLoader<
                    { productVariantId: ID; quantity: number },
                    PriceListResolvedPrice | undefined
                >(
                    items =>
                        this.priceListResolver.resolveBuyerPrices(ctx, [...items], { ...scope, targetKeys }),
                    { cache: false },
                ),
        );
    }
}

function targetKeyString(key: BuyerTargetKey): string {
    return `${key.type}\u0000${key.targetId}`;
}
