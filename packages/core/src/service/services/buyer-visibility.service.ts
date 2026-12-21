import { Injectable, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { chunk } from '@vendure/common/lib/shared-utils';
import { unique } from '@vendure/common/lib/unique';
import { createHash } from 'crypto';
import DataLoader from 'dataloader';
import ms, { StringValue } from 'ms';
import { filter } from 'rxjs/operators';
import { QueryRunner, SelectQueryBuilder } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';

import { RequestContext } from '../../api/common/request-context';
import { CacheService } from '../../cache/cache.service';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { TRANSACTION_MANAGER_KEY } from '../../common/constants';
import { CORE_STARTUP_ERROR_CODES } from '../../common/error/core-startup-error-codes';
import { InternalServerError } from '../../common/error/errors';
import { VendureStartupError } from '../../common/error/vendure-startup-error';
import { BuyerVisibilityStrategy } from '../../config/catalog/buyer-visibility-strategy';
import { Buyer } from '../../config/catalog/product-variant-buyer-price-strategy';
import { ConfigService } from '../../config/config.service';
import { Logger } from '../../config/logger/vendure-logger';
import { IN_LIST_CHUNK_SIZE } from '../../connection/in-list-chunk-size';
import { getActiveQueryRunner } from '../../connection/transaction-context';
import { TransactionSubscriber } from '../../connection/transaction-subscriber';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { VendureEntity } from '../../entity/base/base.entity';
import { CustomerStore } from '../../entity/customer-store/customer-store.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { Product } from '../../entity/product/product.entity';
import { EventBus } from '../../event-bus/event-bus';
import { BuyerVisibilityChangeEvent } from '../../event-bus/events/buyer-visibility-change-event';
import { CustomerEvent } from '../../event-bus/events/customer-event';
import { CustomerGroupChangeEvent } from '../../event-bus/events/customer-group-change-event';
import { StoreLinkEvent } from '../../event-bus/events/store-link-event';
import { previewOverlayOf } from '../helpers/price-preview/preview-context';

import { BuyerIdentityService } from './buyer-identity.service';

/**
 * @description
 * The buyer whose visibility {@link BuyerVisibilityService} resolves.
 *
 * @docsCategory services
 * @docsPage BuyerVisibilityService
 * @since 4.0.0
 */
export interface BuyerVisibilityInput {
    buyer: Buyer;
    /**
     * @description
     * The Seller whose offer is checked. See `BuyerVisibilityStrategy.getVisibility()`.
     */
    sellerId?: ID;
    /**
     * @description
     * Skips the cached keys and asks the strategies again, once for each request: later calls in the
     * same request, fresh or not, use the same keys. `OrderService.checkOrderLines()` passes it.
     */
    fresh?: boolean;
}

/**
 * @description
 * The keys of one {@link BuyerVisibilityStrategy} for a buyer, sorted and without duplicates.
 * `versions[i]` is the version of `keys[i]`.
 *
 * @docsCategory services
 * @docsPage BuyerVisibilityService
 * @since 4.0.0
 */
export type BuyerVisibilitySet = {
    strategyCode: string;
    keys: string[];
    versions: string[];
};

/**
 * @description
 * What a buyer may see: everything, or the ProductVariants that every set lets them see. A strategy
 * that gives `unrestricted` has no set.
 *
 * @docsCategory services
 * @docsPage BuyerVisibilityService
 * @since 4.0.0
 */
export type BuyerVisibility = { unrestricted: true } | { unrestricted: false; sets: BuyerVisibilitySet[] };

/**
 * @description
 * The TypeORM table and column metadata of a {@link BuyerVisibilityStrategy}'s membership table,
 * returned by {@link BuyerVisibilityService.getMembershipMetadata}.
 *
 * @docsCategory services
 * @docsPage BuyerVisibilityService
 * @since 4.0.0
 */
export interface BuyerVisibilityMembershipMetadata {
    entity: Type<VendureEntity>;
    tableName: string;
    keyColumn: ColumnMetadata;
    variantIdColumn: ColumnMetadata;
}

/**
 * @description
 * Above this many keys in one set, Vendure logs a warning: the keys are sent as one list of query
 * parameters, and a database limits how many parameters a statement can have (SQLite to 32,766, for
 * example). A strategy that gives buyers this many keys should group them.
 *
 * @docsCategory services
 * @docsPage BuyerVisibilityService
 * @since 4.0.0
 */
export const BUYER_VISIBILITY_KEYS_WARNING_THRESHOLD = 1000;

const UNRESTRICTED: BuyerVisibility = { unrestricted: true };
const CACHE_TAG = 'buyer-visibility';

/**
 * @description
 * Checks buyer visibility with the configured {@link BuyerVisibilityStrategy}s. Vendure uses it in
 * the purchasable checks of ProductVariants and in the checks of an Order's lines
 * (`OrderService.checkOrderLines()`). Its `applyVariantCondition()` and `applyProductCondition()`
 * build the SQL that limits a query to what the buyer may see. A plugin path that adds variants for a
 * buyer, such as a quote, a shopping list or a quick order, calls `isVisible()`, so that it agrees
 * with the purchasable checks.
 *
 * @example
 * ```ts
 * // In a quick order, keep the variants which the Customer of the Order may see
 * const visibleIds = await this.buyerVisibilityService.isVisible(ctx, variantIds, {
 *     buyer: this.buyerIdentityService.forCustomer(ctx, order.customerId),
 *     fresh: true,
 * });
 * ```
 *
 * The keys of a buyer are cached in the {@link CacheService} for each Store, Seller, Customer and
 * Company, or, in the Shop API, under a shared guest key for a buyer without a Customer, for up to
 * `authOptions.sessionCacheTTL`. So a change that another server process makes can take that long to
 * reach browsing. Changes to a Customer's groups and Store links in this process clear the cache at
 * once, and a plugin clears it with `invalidate()`. The checks of an Order's lines pass
 * `fresh: true`, so they resolve the keys again once for each request and never use the cache.
 *
 * @docsCategory services
 * @docsPage BuyerVisibilityService
 * @docsWeight 0
 * @since 4.0.0
 */
@Injectable()
export class BuyerVisibilityService implements OnModuleInit, OnApplicationBootstrap {
    private paramCounters = new WeakMap<SelectQueryBuilder<any>, number>();
    private warnedStrategies = new Set<string>();

    constructor(
        private configService: ConfigService,
        private connection: TransactionalConnection,
        private cacheService: CacheService,
        private requestCache: RequestContextCacheService,
        private eventBus: EventBus,
        private transactionSubscriber: TransactionSubscriber,
        private buyerIdentityService: BuyerIdentityService,
    ) {}

    onModuleInit() {
        this.eventBus.ofType(CustomerGroupChangeEvent).subscribe(event => {
            this.runInBackground(this.invalidate(event.ctx, { customerIds: event.customers.map(c => c.id) }));
        });
        this.eventBus.ofType(CustomerEvent).subscribe(event => {
            if (event.type !== 'created') {
                this.runInBackground(this.invalidate(event.ctx, { customerIds: [event.entity.id] }));
            }
        });
        this.eventBus
            .ofType(StoreLinkEvent)
            .pipe(filter(event => event.linkEntity === CustomerStore))
            .subscribe(event => {
                this.runInBackground(this.invalidate(event.ctx, { customerIds: [event.rootId] }));
            });
    }

    /**
     * Checks that each strategy's membership table is a registered entity with the named columns.
     */
    onApplicationBootstrap() {
        for (const strategy of this.strategies) {
            const { entity, keyColumn, variantIdColumn } = strategy.getMembership();
            const dataSource = this.connection.rawConnection;
            const metadata = dataSource.hasMetadata(entity) ? dataSource.getMetadata(entity) : undefined;
            const missing = !metadata
                ? `its entity ${entity.name} is not registered`
                : [keyColumn, variantIdColumn]
                      .filter(column => !metadata.findColumnWithPropertyPath(column))
                      .map(column => `${entity.name} has no column "${column}"`)
                      .join(', ');
            if (missing) {
                throw new VendureStartupError({
                    code: CORE_STARTUP_ERROR_CODES.invalidBuyerVisibilityMembership,
                    message: `The membership table of BuyerVisibilityStrategy "${strategy.code}" is invalid: ${missing}.`,
                    fix: [
                        {
                            description:
                                'Return from getMembership() an entity of the plugin, and the property names of its key and ProductVariant ID columns',
                        },
                    ],
                });
            }
        }
    }

    /**
     * @description
     * Whether any {@link BuyerVisibilityStrategy} is configured. Without one, every buyer is unrestricted.
     */
    hasStrategies(): boolean {
        return this.strategies.length > 0;
    }

    /**
     * @description
     * The TypeORM table and column metadata for the membership table of the configured
     * {@link BuyerVisibilityStrategy} with the given code.
     */
    getMembershipMetadata(strategyCode: string): BuyerVisibilityMembershipMetadata {
        const strategy = this.getStrategy(strategyCode);
        const { entity, keyColumn, variantIdColumn } = strategy.getMembership();
        const dataSource = this.connection.rawConnection;
        if (!dataSource.hasMetadata(entity)) {
            throw new InternalServerError(
                `The membership entity ${entity.name} of BuyerVisibilityStrategy "${strategyCode}" is not registered`,
            );
        }
        const metadata = dataSource.getMetadata(entity);
        const resolveColumn = (propertyPath: string): ColumnMetadata => {
            const column = metadata.findColumnWithPropertyPath(propertyPath);
            if (!column) {
                throw new InternalServerError(`${metadata.name} has no column "${propertyPath}"`);
            }
            return column;
        };
        return {
            entity,
            tableName: metadata.tableName,
            keyColumn: resolveColumn(keyColumn),
            variantIdColumn: resolveColumn(variantIdColumn),
        };
    }

    /**
     * @description
     * The keys of each strategy for the buyer in the Store of the context, or `unrestricted` when no
     * strategy restricts the buyer.
     */
    async getVisibility(ctx: RequestContext, input: BuyerVisibilityInput): Promise<BuyerVisibility> {
        if (!this.hasStrategies()) {
            return UNRESTRICTED;
        }
        const identity = await this.getIdentity(ctx, input);
        const requestKey = `BuyerVisibilityService.visibility(${identity.cacheKey})`;
        if (previewOverlayOf(ctx)) {
            // A sessionless preview must neither consume nor populate the Shop's shared
            // visibility, even when a caller asks for fresh keys.
            return this.requestCache.get(ctx, requestKey, () => this.resolve(ctx, input));
        }
        if (input.fresh) {
            // Resolved once for each request; later calls of the request use the same keys
            return this.requestCache.get(ctx, `BuyerVisibilityService.fresh(${identity.cacheKey})`, () => {
                const visibility = this.resolve(ctx, input);
                this.requestCache.set(ctx, requestKey, visibility);
                this.runInBackground(visibility.then(v => this.writeCache(identity, v)));
                return visibility;
            });
        }
        return this.requestCache.get(ctx, requestKey, async () => {
            const cached = identity.shared
                ? await this.cacheService.get<BuyerVisibility>(identity.cacheKey)
                : undefined;
            if (cached) {
                return cached;
            }
            const visibility = await this.resolve(ctx, input);
            await this.writeCache(identity, visibility);
            return visibility;
        });
    }

    /**
     * @description
     * What the active buyer may see, for the Shop API catalog reads: the visibility of the Buyer of
     * the active User (`BuyerIdentityService.forActiveUser()`) in the Shop API, and unrestricted
     * elsewhere. Admin reads, and reads of the lines of an Order, never apply buyer visibility.
     */
    getActiveBuyerVisibility(ctx: RequestContext): Promise<BuyerVisibility> {
        if (ctx.apiType !== 'shop' || !this.hasStrategies()) {
            return Promise.resolve(UNRESTRICTED);
        }
        return this.getVisibility(ctx, { buyer: this.buyerIdentityService.forActiveUser(ctx) });
    }

    /**
     * @description
     * A short digest of what the active buyer may see (`getActiveBuyerVisibility()`), for response
     * caches: two requests in the same Store, Market and SalesChannel with the same hash see the
     * same catalog. It is built from each strategy's code and its sorted `key:version` pairs, and it
     * does not vary from request to request. Every unrestricted buyer, a guest or a buyer with no
     * catalog, gets the same hash, also when no strategy is configured. It is a SHA-256 digest, so
     * it does not reveal the keys.
     *
     * It reads the cached keys, so a new version of a key reaches the hash when the plugin calls
     * `invalidate()`, or when the cached keys expire after `authOptions.sessionCacheTTL`. A plugin
     * that changes the variants behind a key calls `invalidate()` for the key's buyers.
     */
    async getActiveBuyerVisibilityHash(ctx: RequestContext): Promise<string> {
        return this.getHash(await this.getActiveBuyerVisibility(ctx));
    }

    /**
     * @description
     * The digest of `getActiveBuyerVisibilityHash()` for any visibility.
     */
    getHash(visibility: BuyerVisibility): string {
        const sets = visibility.unrestricted
            ? []
            : [...visibility.sets]
                  .sort((a, b) =>
                      a.strategyCode < b.strategyCode ? -1 : a.strategyCode > b.strategyCode ? 1 : 0,
                  )
                  .map(set => [set.strategyCode, set.keys.map((key, i) => [key, set.versions[i]])]);
        return createHash('sha256').update(JSON.stringify(sets)).digest('hex').slice(0, 32);
    }

    /**
     * @description
     * Limits a Shop API query to the ProductVariants that the active buyer may see, as
     * `applyVariantCondition()` does with `getActiveBuyerVisibility()`. Adds nothing elsewhere.
     */
    async applyActiveBuyerVariantCondition(
        ctx: RequestContext,
        qb: SelectQueryBuilder<any>,
        variantAlias: string,
    ): Promise<void> {
        this.applyVariantCondition(qb, variantAlias, await this.getActiveBuyerVisibility(ctx));
    }

    /**
     * @description
     * Limits a Shop API query to the Products that the active buyer may see, as
     * `applyProductCondition()` does with `getActiveBuyerVisibility()`. Adds nothing elsewhere.
     */
    async applyActiveBuyerProductCondition(
        ctx: RequestContext,
        qb: SelectQueryBuilder<any>,
        productAlias: string,
    ): Promise<void> {
        this.applyProductCondition(qb, productAlias, await this.getActiveBuyerVisibility(ctx));
    }

    /**
     * @description
     * Whether the buyer may see the ProductVariant. The buyer is the `buyer` argument, which is
     * checked in any API, or else the active buyer in the Shop API. Without either, as in the Admin
     * API without a buyer, buyer visibility is not checked. `ProductVariantService.getPurchasableStatus()`
     * decides the same way. The `fresh` option is that of `getVisibility()`.
     */
    async isVisibleToBuyer(
        ctx: RequestContext,
        variantId: ID,
        options: { buyer?: Buyer; fresh?: boolean } = {},
    ): Promise<boolean> {
        const { buyer, fresh } = options;
        if (!this.hasStrategies() || (!buyer && ctx.apiType !== 'shop')) {
            return true;
        }
        const visible = await this.isVisible(ctx, [variantId], {
            buyer: buyer ?? this.buyerIdentityService.forActiveUser(ctx),
            fresh,
        });
        return visible.length > 0;
    }

    /**
     * @description
     * Whether the active buyer may see the Product: whether it has at least one ProductVariant, not
     * deleted, that they may see, as `applyProductCondition()` decides. Always true outside the
     * Shop API.
     */
    async isProductVisibleToActiveBuyer(ctx: RequestContext, productId: ID): Promise<boolean> {
        const visibility = await this.getActiveBuyerVisibility(ctx);
        if (visibility.unrestricted) {
            return true;
        }
        const qb = this.connection
            .getRepository(ctx, Product)
            .createQueryBuilder('product')
            .select('product.id')
            .where('product.id = :productId', { productId });
        this.applyProductCondition(qb, 'product', visibility);
        return (await qb.getCount()) > 0;
    }

    /**
     * @description
     * The given ProductVariant IDs that the buyer may see, in the given order: those that every
     * strategy lets the buyer see. It runs one query for each strategy, and remembers the answers
     * for the rest of the request, so checking every line of an Order at once and then each line
     * runs no further query.
     */
    async isVisible(ctx: RequestContext, variantIds: ID[], input: BuyerVisibilityInput): Promise<ID[]> {
        const visibility = await this.getVisibility(ctx, input);
        if (visibility.unrestricted || !variantIds.length) {
            return variantIds;
        }
        const bySet = await Promise.all(
            visibility.sets.map(set => this.getVisibleInSet(ctx, set, variantIds)),
        );
        return variantIds.filter(id => bySet.every(visible => visible.get(String(id))));
    }

    /**
     * @description
     * Why the variant is hidden from the buyer: the `explain()` of the first strategy that hides it,
     * or `undefined` when it is visible or the strategy gives no detail.
     */
    async explain(
        ctx: RequestContext,
        variantId: ID,
        input: BuyerVisibilityInput,
    ): Promise<string | undefined> {
        const visibility = await this.getVisibility(ctx, input);
        if (visibility.unrestricted) {
            return undefined;
        }
        for (const set of visibility.sets) {
            const visible = await this.getVisibleInSet(ctx, set, [variantId]);
            if (!visible.get(String(variantId))) {
                const strategy = this.strategies.find(s => s.code === set.strategyCode);
                return strategy?.explain?.(ctx, { buyer: input.buyer, variantId, keys: set.keys });
            }
        }
    }

    /**
     * @description
     * Limits the query to the ProductVariants that the buyer may see. `variantAlias` is the alias of
     * a ProductVariant in the query, letters, digits and "_" only. It adds nothing for an unrestricted
     * buyer.
     */
    applyVariantCondition<T extends object>(
        qb: SelectQueryBuilder<T>,
        variantAlias: string,
        visibility: BuyerVisibility,
    ): SelectQueryBuilder<T> {
        const condition = this.getVariantCondition(qb, variantAlias, visibility);
        return condition ? qb.andWhere(condition) : qb;
    }

    /**
     * @description
     * Limits the query to the Products that the buyer may see: those with at least one ProductVariant,
     * not deleted, that the buyer may see. `productAlias` is the alias of a Product in the query. It
     * adds nothing for an unrestricted buyer.
     */
    applyProductCondition<T extends object>(
        qb: SelectQueryBuilder<T>,
        productAlias: string,
        visibility: BuyerVisibility,
    ): SelectQueryBuilder<T> {
        const condition = this.getProductCondition(qb, productAlias, visibility);
        return condition ? qb.andWhere(condition) : qb;
    }

    /**
     * @description
     * The SQL condition of `applyVariantCondition()`, for a query that needs it inside another
     * condition, or `undefined` for an unrestricted buyer. Its parameters are set on `qb`.
     */
    getVariantCondition(
        qb: SelectQueryBuilder<any>,
        variantAlias: string,
        visibility: BuyerVisibility,
    ): string | undefined {
        assertAlias(variantAlias);
        if (visibility.unrestricted) {
            return undefined;
        }
        const conditions = visibility.sets.map(set => this.setCondition(qb, variantAlias, set));
        return conditions.length ? `(${conditions.join(' AND ')})` : undefined;
    }

    /**
     * @description
     * The SQL condition of `applyProductCondition()`, or `undefined` for an unrestricted buyer. Its
     * parameters are set on `qb`.
     */
    getProductCondition(
        qb: SelectQueryBuilder<any>,
        productAlias: string,
        visibility: BuyerVisibility,
    ): string | undefined {
        assertAlias(productAlias);
        if (visibility.unrestricted || !visibility.sets.length) {
            return undefined;
        }
        const variantAlias = `${productAlias}__bvVariant${this.nextParamIndex(qb)}`;
        const sub = qb
            .subQuery()
            .select('1')
            .from(ProductVariant, variantAlias)
            .where(`${variantAlias}.productId = ${productAlias}.id`)
            .andWhere(`${variantAlias}.deletedAt IS NULL`)
            .andWhere(this.getVariantCondition(qb, variantAlias, visibility) as string);
        return `EXISTS ${sub.getQuery()}`;
    }

    /**
     * @description
     * Clears the cached visibility of the given Customers, of every buyer in the given Store, or of
     * every buyer when neither is given, and publishes a {@link BuyerVisibilityChangeEvent}. A plugin
     * calls it when the data behind its {@link BuyerVisibilityStrategy} changes, for example the
     * targets or contents of a buyer catalog. A change of contents that bumps the key's version needs
     * it too, so that the next read sees the new version.
     *
     * Inside a transaction, the cache is cleared at once and again once the transaction commits, so
     * that keys which a concurrent request read before the commit are not kept. The event is
     * published once the transaction commits, as every event is.
     */
    async invalidate(ctx: RequestContext, input: { customerIds?: ID[]; storeId?: ID } = {}): Promise<void> {
        if (!this.hasStrategies()) {
            return;
        }
        const { customerIds, storeId } = input;
        const tags = [
            ...(customerIds ?? []).map(id => `${CACHE_TAG}:customer:${String(id)}`),
            ...(storeId != null ? [`${CACHE_TAG}:store:${String(storeId)}`] : []),
        ];
        const tagsToClear = tags.length ? tags : [CACHE_TAG];
        await this.cacheService.invalidateTags(tagsToClear);
        const queryRunner = getActiveQueryRunner(ctx);
        if (queryRunner) {
            this.runInBackground(
                this.transactionSubscriber
                    .awaitRelease(queryRunner)
                    .then(() => this.cacheService.invalidateTags(tagsToClear)),
            );
        }
        await this.eventBus.publish(new BuyerVisibilityChangeEvent(ctx, customerIds, storeId));
    }

    private async resolve(ctx: RequestContext, input: BuyerVisibilityInput): Promise<BuyerVisibility> {
        const sets: BuyerVisibilitySet[] = [];
        for (const strategy of this.strategies) {
            const result = await strategy.getVisibility(ctx, {
                buyer: input.buyer,
                sellerId: input.sellerId,
            });
            if (result.unrestricted) {
                continue;
            }
            const versions = new Map(result.keys.map(k => [String(k.key), String(k.version)]));
            const keys = [...versions.keys()].sort((a, b) => a.localeCompare(b));
            if (
                keys.length > BUYER_VISIBILITY_KEYS_WARNING_THRESHOLD &&
                !this.warnedStrategies.has(strategy.code)
            ) {
                this.warnedStrategies.add(strategy.code);
                Logger.warn(
                    `BuyerVisibilityStrategy "${strategy.code}" gave a buyer ${keys.length} keys. Above ` +
                        `${BUYER_VISIBILITY_KEYS_WARNING_THRESHOLD} keys, consider grouping them.`,
                );
            }
            sets.push({
                strategyCode: strategy.code,
                keys,
                versions: keys.map(k => versions.get(k) as string),
            });
        }
        return sets.length ? { unrestricted: false, sets } : UNRESTRICTED;
    }

    private async getVisibleInSet(
        ctx: RequestContext,
        set: BuyerVisibilitySet,
        variantIds: ID[],
    ): Promise<Map<string, boolean>> {
        // One loader for each set and request: the checks of one tick share one query, and each
        // answer is kept for the rest of the request
        const loaders = this.requestCache.get(
            ctx,
            'BuyerVisibilityService.visibleBySet',
            () => new WeakMap<BuyerVisibilitySet, DataLoader<string, boolean>>(),
        );
        let loader = loaders.get(set);
        if (!loader) {
            loader = new DataLoader<string, boolean>(
                async batch => {
                    const visible = await this.findVisibleInSet(ctx, set, [...batch]);
                    return batch.map(id => visible.has(id));
                },
                { maxBatchSize: 500 },
            );
            loaders.set(set, loader);
        }
        const ids = unique(variantIds.map(String));
        const results = await loader.loadMany(ids);
        return new Map(
            ids.map((id, i) => {
                const result = results[i];
                if (result instanceof Error) {
                    throw result;
                }
                return [id, result];
            }),
        );
    }

    private async findVisibleInSet(
        ctx: RequestContext,
        set: BuyerVisibilitySet,
        variantIds: string[],
    ): Promise<Set<string>> {
        if (!set.keys.length || !variantIds.length) {
            return new Set();
        }
        const { entity, keyColumn, variantIdColumn } = this.getMembershipMetadata(set.strategyCode);
        const visible = new Set<string>();
        const chunkSize = IN_LIST_CHUNK_SIZE;
        for (const variantChunk of chunk(variantIds, chunkSize)) {
            for (const keyChunk of chunk(set.keys, chunkSize)) {
                const rows: Array<{ variantId: ID }> = await this.connection
                    .getRepository(ctx, entity)
                    .createQueryBuilder('membership')
                    .select(`membership.${variantIdColumn.propertyPath}`, 'variantId')
                    .distinct(true)
                    .where(`membership.${variantIdColumn.propertyPath} IN (:...variantIds)`, {
                        variantIds: variantChunk,
                    })
                    .andWhere(`membership.${keyColumn.propertyPath} IN (:...keys)`, { keys: keyChunk })
                    .getRawMany();
                for (const row of rows) {
                    visible.add(String(row.variantId));
                }
            }
        }
        return visible;
    }

    private setCondition(qb: SelectQueryBuilder<any>, variantAlias: string, set: BuyerVisibilitySet): string {
        if (!set.keys.length) {
            return '1 = 0';
        }
        const n = this.nextParamIndex(qb);
        const { entity, keyColumn, variantIdColumn } = this.getMembershipMetadata(set.strategyCode);
        const alias = `${variantAlias}__bv${n}`;
        const param = `buyerVisibilityKeys${n}`;
        qb.setParameter(param, set.keys);
        const sub = qb
            .subQuery()
            .select('1')
            .from(entity, alias)
            .where(`${alias}.${variantIdColumn.propertyPath} = ${variantAlias}.id`)
            .andWhere(`${alias}.${keyColumn.propertyPath} IN (:...${param})`);
        return `EXISTS ${sub.getQuery()}`;
    }

    private nextParamIndex(qb: SelectQueryBuilder<any>): number {
        const n = this.paramCounters.get(qb) ?? 0;
        this.paramCounters.set(qb, n + 1);
        return n;
    }

    /**
     * The cache key of the buyer, Store and Seller. A buyer without a Customer shares a guest key
     * in the Shop API (per Store, Seller and Company), and is not cached in the shared cache
     * elsewhere.
     */
    private async getIdentity(
        ctx: RequestContext,
        input: BuyerVisibilityInput,
    ): Promise<{ cacheKey: string; shared: boolean; tags: string[] }> {
        const [customerId, company] = await Promise.all([
            input.buyer.getCustomerId(),
            input.buyer.getCompany(),
        ]);
        const storeId = ctx.store?.id != null ? String(ctx.store.id) : 'global';
        const scope = `${CACHE_TAG}:${storeId}:${String(input.sellerId ?? '')}`;
        const tags = [CACHE_TAG, `${CACHE_TAG}:store:${storeId}`];
        if (customerId != null) {
            tags.push(`${CACHE_TAG}:customer:${String(customerId)}`);
            return {
                cacheKey: `${scope}:customer:${String(customerId)}:${String(company?.id ?? '')}`,
                shared: true,
                tags,
            };
        }
        const companyKey = String(company?.id ?? '');
        if (ctx.apiType === 'shop') {
            return { cacheKey: `${scope}:guest:${companyKey}`, shared: true, tags };
        }
        return { cacheKey: `${scope}:none:${companyKey}`, shared: false, tags };
    }

    private async writeCache(
        identity: { cacheKey: string; shared: boolean; tags: string[] },
        visibility: BuyerVisibility,
    ): Promise<void> {
        if (identity.shared) {
            await this.cacheService.set(identity.cacheKey, visibility, {
                ttl: this.getTtlMs(),
                tags: identity.tags,
            });
        }
    }

    private runInBackground(work: Promise<unknown>) {
        work.catch((e: any) =>
            Logger.error(`BuyerVisibilityService: ${String(e?.message ?? e)}`, undefined, e?.stack),
        );
    }

    private getTtlMs(): number {
        const { sessionCacheTTL } = this.configService.authOptions;
        return typeof sessionCacheTTL === 'string'
            ? ms(sessionCacheTTL as StringValue)
            : (sessionCacheTTL ?? 300) * 1000;
    }

    private getStrategy(code: string): BuyerVisibilityStrategy {
        const strategy = this.strategies.find(s => s.code === code);
        if (!strategy) {
            throw new InternalServerError(`No BuyerVisibilityStrategy with the code "${code}" is configured`);
        }
        return strategy;
    }

    private get strategies(): BuyerVisibilityStrategy[] {
        return this.configService.catalogOptions.buyerVisibilityStrategies ?? [];
    }
}

function assertAlias(alias: string) {
    if (!/^\w+$/.test(alias)) {
        throw new InternalServerError(`Invalid query alias "${alias}"`);
    }
}
