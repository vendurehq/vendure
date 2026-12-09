import { ID } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';

import { RequestContext } from '../../api/common/request-context';
import type { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { PUBLIC_BUYER_TARGET_TYPE } from '../../common/constants';
import { Injector } from '../../common/injector';
import { PriceCalculationResult } from '../../common/types/common-types';
import type { TransactionalConnection } from '../../connection/transactional-connection';
import { PriceListTarget } from '../../entity/price-list/price-list-target.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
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

/**
 * @description
 * The default {@link ProductVariantBuyerPriceStrategy}. It resolves the buyer's price from the
 * {@link PriceList}s of the Store, as the catalog price is resolved, but at the line's quantity and
 * with the lists that target the buyer: the keys that the {@link BuyerTargetService} gives for it,
 * such as its Customer, the Customer's groups and the SalesChannel of the context, and the targets
 * of plugins. So quantity tiers and buyer-specific lists apply. Without any, the price is the
 * catalog price (`listPrice`). The result's `metadata` names the list that the price comes from, as
 * `appliedPriceList: { id, code }`.
 *
 * For a Seller's offer (`sellerId`), the lists are the Seller's own, and the base is the Seller's
 * base list.
 *
 * It needs no query for a quantity of 1 when no list of the Store, or of the Seller, targets a
 * buyer. Otherwise the buyer prices of one tick are resolved in one query.
 *
 * @docsCategory products & stock
 * @docsPage ProductVariantBuyerPriceStrategy
 * @since 4.0.0
 */
export class DefaultProductVariantBuyerPriceStrategy implements ProductVariantBuyerPriceStrategy {
    private connection: TransactionalConnection;
    private requestCache: RequestContextCacheService;
    private priceListResolver: PriceListResolver;
    private productPriceApplicator: ProductPriceApplicator;
    private buyerTargetService: BuyerTargetService;

    async init(injector: Injector) {
        // Imported here, as they import the config themselves
        const { TransactionalConnection } = await import('../../connection/transactional-connection.js');
        const { RequestContextCacheService } = await import('../../cache/request-context-cache.service.js');
        const { PriceListResolver } =
            await import('../../service/helpers/price-list-resolver/price-list-resolver.js');
        const { ProductPriceApplicator } =
            await import('../../service/helpers/product-price-applicator/product-price-applicator.js');
        this.connection = injector.get(TransactionalConnection);
        this.requestCache = injector.get(RequestContextCacheService);
        this.priceListResolver = injector.get(PriceListResolver);
        const { BuyerTargetService } = await import('../../service/services/buyer-target.service.js');
        this.productPriceApplicator = injector.get(ProductPriceApplicator);
        this.buyerTargetService = injector.get(BuyerTargetService);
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
            metadata: { appliedPriceList: { id: resolved.priceListId, code: resolved.priceListCode } },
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
        const inUse = await this.getTargetKeysInUse(ctx, scope);
        if (!inUse.size) {
            return [];
        }
        const keys = await this.buyerTargetService.getTargetKeys(ctx, buyer);
        return keys.filter(key => inUse.has(targetKeyString(key)));
    }

    /**
     * The non-public targets of the lists which can apply in the Store and currency, once per
     * request. Validity and Markets are left to the resolver.
     */
    private getTargetKeysInUse(ctx: RequestContext, scope: PriceListResolutionScope): Promise<Set<string>> {
        return this.requestCache.get(
            ctx,
            `DefaultProductVariantBuyerPriceStrategy.targets.${String(scope.storeId)}.${String(
                scope.sellerId ?? '',
            )}.${scope.currencyCode}`,
            async () => {
                const qb = this.connection
                    .getRepository(ctx, PriceListTarget)
                    .createQueryBuilder('target')
                    .innerJoin('target.priceList', 'list')
                    .select('target.type', 'type')
                    .addSelect('target.targetId', 'targetId')
                    .distinct(true)
                    .where('target.type != :public', { public: PUBLIC_BUYER_TARGET_TYPE })
                    .andWhere('list.currencyCode = :currencyCode', { currencyCode: scope.currencyCode });
                const rows = await (
                    scope.sellerId != null
                        ? qb
                              .setParameter('listSellerId', scope.sellerId)
                              .andWhere(sellerPriceListCondition(qb, 'list', ':listSellerId'))
                        : qb.andWhere(storePriceListCondition(qb, 'list', scope.storeId))
                ).getRawMany<BuyerTargetKey>();
                return new Set(rows.map(row => targetKeyString(row)));
            },
        );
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
