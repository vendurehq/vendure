import { Injectable } from '@nestjs/common';
import { GlobalFlag } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import DataLoader from 'dataloader';
import {
    In,
    LessThan,
    LockNotSupportedOnGivenDriverError,
    PessimisticLockTransactionRequiredError,
} from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { InternalServerError } from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import { idsAreEqual } from '../../common/utils';
import { DefaultStockComponentStrategy } from '../../config/catalog/default-stock-component-strategy';
import { StockComponent } from '../../config/catalog/stock-component-strategy';
import { AvailableStock } from '../../config/catalog/stock-location-strategy';
import { getStockSettings } from '../../config/catalog/stock-settings';
import { resolveTrackInventory } from '../../config/catalog/track-inventory';
import { ConfigService } from '../../config/config.service';
import { Logger } from '../../config/logger/vendure-logger';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { StockLevel } from '../../entity/stock-level/stock-level.entity';
import { OrderLineStockLedger } from '../helpers/utils/order-line-stock-ledger';
import { compareIdsForLockOrder } from '../helpers/utils/stock-lock-order';

import { GlobalSettingsService } from './global-settings.service';
import { StockLocationService } from './stock-location.service';

const loggerCtx = 'StockLevelService';

/**
 * @description
 * Options which control how the stock levels of a {@link ProductVariant} are read.
 *
 * @docsCategory services
 * @since 3.7.4
 */
export interface StockLevelReadOptions {
    /**
     * @description
     * When `true`, a write lock is taken on the underlying {@link StockLevel} rows and held until
     * the surrounding transaction commits. Use it when the returned figures decide whether stock
     * may be allocated, and the allocation happens in the same transaction. Databases without row
     * locks (SQLite and SQL.js) fall back to an unlocked read.
     *
     * The lock covers every StockLevel row of the ProductVariant, whatever its
     * {@link StockLocation} or Channel, because that is the set the figures are derived from.
     * Two checkouts of the same variant therefore wait for each other even when they draw on
     * different stock locations, which {@link MultiChannelStockLocationStrategy} otherwise
     * treats as independent.
     *
     * @default false
     */
    lockStockLevels?: boolean;
    /**
     * @description
     * The ProductVariant, when the caller already has it, so its `trackInventory` need not be
     * loaded. Otherwise it is loaded with a request-scoped batching loader.
     *
     * @since 4.0.0
     */
    productVariant?: Pick<ProductVariant, 'id' | 'trackInventory'>;
    /**
     * @description
     * The Seller whose offer the stock is for. Its stock is that of the Seller's own locations (see
     * `StockLocationService.getOfferStockLocationIds()`). `null` or omitted is the shop's own offer.
     *
     * @since 4.0.0
     */
    sellerId?: ID | null;
    /**
     * @description
     * The Order whose stock reservations do not count against the saleable stock, so that an Order
     * does not compete with its own reservations. Only read by
     * `ProductVariantService.getSaleableStockLevel()`.
     *
     * @since 4.0.0
     */
    orderId?: ID;
    /**
     * @description
     * Other OrderLines whose stock is not available to the ProductVariant: the stock which they
     * use, in the offer of `sellerId`, is subtracted. A line uses the stock of its own variant, or
     * of the components of its variant (see {@link StockComponentStrategy}). Use it for the other
     * lines of the same Order, which are not reserved or allocated yet. Only read by
     * `ProductVariantService.getSaleableStockLevel()`.
     *
     * @since 4.0.0
     */
    otherOrderLines?: Array<{ productVariantId: ID; quantity: number; sellerId?: ID | null }>;
}

/**
 * @description
 * Options which control which {@link StockLevel} rows
 * {@link StockLevelService.lockStockLevelsForVariants} locks.
 *
 * @docsCategory services
 * @since 3.7.4
 */
export interface StockLevelLockOptions {
    /**
     * @description
     * When `true`, ProductVariants which do not track inventory are locked as well.
     *
     * Leave it `false` when the lock protects a saleable stock check, as the order paths do:
     * an untracked variant has no stock to check, so locking it would only make concurrent
     * checkouts of that variant wait for each other.
     *
     * Set it to `true` when the transaction derives what it writes from the current
     * `stockOnHand`, as an absolute stock adjustment does. That read-then-write needs the lock
     * whether or not the variant tracks inventory, because an admin can set the `stockOnHand` of
     * an untracked variant just the same.
     *
     * @default false
     */
    includeUntrackedVariants?: boolean;
}

/**
 * @description
 * The StockLevelService is responsible for managing the stock levels of ProductVariants.
 * Whenever you need to adjust the `stockOnHand` or `stockAllocated` for a ProductVariant,
 * you should use this service.
 *
 * @docsCategory services
 * @since 2.0.0
 */
@Injectable()
@Instrument()
export class StockLevelService {
    private hasWarnedAboutMissingRowLockSupport = false;
    private hasWarnedAboutMissingTransaction = false;

    constructor(
        private connection: TransactionalConnection,
        private stockLocationService: StockLocationService,
        private configService: ConfigService,
        private requestCache: RequestContextCacheService,
        private globalSettingsService: GlobalSettingsService,
    ) {}

    /**
     * @description
     * Returns the components whose stock the ProductVariant uses, as the configured
     * {@link StockComponentStrategy} gives them. Components with the same ProductVariant are
     * merged. The result is cached for the duration of the request.
     *
     * @since 4.0.0
     */
    async getStockComponents(
        ctx: RequestContext,
        productVariant: ID | ProductVariant,
    ): Promise<StockComponent[]> {
        const id = typeof productVariant === 'object' ? productVariant.id : productVariant;
        const { stockComponentStrategy } = this.configService.catalogOptions;
        if (
            stockComponentStrategy.getStockComponents ===
            DefaultStockComponentStrategy.prototype.getStockComponents
        ) {
            // The default needs no ProductVariant to be loaded
            return [{ productVariantId: id, quantity: 1 }];
        }
        return this.requestCache.get(ctx, `StockLevelService.stockComponents:${String(id)}`, async () => {
            const variant =
                typeof productVariant === 'object'
                    ? productVariant
                    : await this.connection.getRepository(ctx, ProductVariant).findOne({
                          where: { id },
                          loadEagerRelations: false,
                      });
            if (!variant) {
                // Not for the strategy to judge: the caller reports the unknown id
                return [{ productVariantId: id, quantity: 1 }];
            }
            const components: StockComponent[] = [];
            for (const component of await stockComponentStrategy.getStockComponents(ctx, variant)) {
                if (!Number.isInteger(component.quantity) || component.quantity < 1) {
                    throw new InternalServerError(
                        `The StockComponentStrategy gave ProductVariant ${String(id)} a component ` +
                            `with the quantity ${component.quantity}, which is not a positive integer`,
                    );
                }
                const existing = components.find(c =>
                    idsAreEqual(c.productVariantId, component.productVariantId),
                );
                if (existing) {
                    existing.quantity += component.quantity;
                } else {
                    components.push({
                        productVariantId: component.productVariantId,
                        quantity: component.quantity,
                    });
                }
            }
            if (!components.length) {
                throw new InternalServerError(
                    `The StockComponentStrategy gave ProductVariant ${String(id)} no components`,
                );
            }
            // The stock movements of a line of such a variant could not tell it from a variant which
            // uses its own stock, so the components fixed at allocation could not be read back.
            if (
                components.length === 1 &&
                idsAreEqual(components[0].productVariantId, id) &&
                components[0].quantity !== 1
            ) {
                throw new InternalServerError(
                    `The StockComponentStrategy gave ProductVariant ${String(id)} itself as its only ` +
                        'component, with a quantity other than 1',
                );
            }
            return components;
        });
    }

    /**
     * @description
     * Returns the components whose stock the OrderLine uses. They are fixed when the stock of the
     * line is first allocated: a line with Allocations reads them from its stock movements, each
     * component with the units it holds divided by the quantity of the line. A line without
     * Allocations gets them from {@link StockLevelService.getStockComponents}.
     *
     * The quantity of the line and its stock movements must agree: call it before a stock movement
     * of the line is written, not between that and the change of the line quantity.
     *
     * @since 4.0.0
     */
    async getStockComponentsOfOrderLine(
        ctx: RequestContext,
        orderLine: Pick<OrderLine, 'id' | 'productVariantId' | 'quantity'> & {
            productVariant?: ProductVariant;
        },
    ): Promise<StockComponent[]> {
        const ledger = await OrderLineStockLedger.load(ctx, this.connection, orderLine.id);
        const variantIds = ledger.allocatedVariantIds;
        if (!variantIds.length) {
            return this.getStockComponents(ctx, orderLine.productVariant ?? orderLine.productVariantId);
        }
        if (variantIds.length === 1 && idsAreEqual(variantIds[0], orderLine.productVariantId)) {
            return [{ productVariantId: orderLine.productVariantId, quantity: 1 }];
        }
        if (orderLine.quantity <= 0 || variantIds.every(id => ledger.heldQuantity(id) <= 0)) {
            // Nothing is held any more, for example after the line was cancelled
            return this.getStockComponents(ctx, orderLine.productVariant ?? orderLine.productVariantId);
        }
        const components: StockComponent[] = [];
        for (const productVariantId of variantIds) {
            const held = ledger.heldQuantity(productVariantId);
            if (held <= 0 || held % orderLine.quantity !== 0) {
                Logger.warn(
                    `OrderLine ${String(orderLine.id)}: its stock movements of ProductVariant ` +
                        `${String(productVariantId)} (${held}) do not divide by its quantity ` +
                        `(${orderLine.quantity}), so its components are taken from the StockComponentStrategy`,
                    loggerCtx,
                );
                return this.getStockComponents(ctx, orderLine.productVariant ?? orderLine.productVariantId);
            }
            components.push({ productVariantId, quantity: held / orderLine.quantity });
        }
        return components;
    }

    /**
     * @description
     * Returns the StockLevel for the given {@link ProductVariant} and {@link StockLocation}.
     */
    async getStockLevel(ctx: RequestContext, productVariantId: ID, stockLocationId: ID): Promise<StockLevel> {
        const stockLevel = await this.connection.getRepository(ctx, StockLevel).findOne({
            where: {
                productVariantId,
                stockLocationId,
            },
        });
        if (stockLevel) {
            return stockLevel;
        }
        return this.connection.getRepository(ctx, StockLevel).save(
            new StockLevel({
                productVariantId,
                stockLocationId,
                stockOnHand: 0,
                stockAllocated: 0,
            }),
        );
    }

    async getStockLevelsForVariant(ctx: RequestContext, productVariantId: ID): Promise<StockLevel[]> {
        return this.getChannelStockLevelsLoader(ctx).load(productVariantId);
    }

    /**
     * @description
     * Returns the available stock (on hand and allocated) for the given {@link ProductVariant}. This is determined
     * by the configured {@link StockLocationStrategy}.
     *
     * Pass `{ lockStockLevels: true }` when the caller is about to allocate stock based on the
     * returned figures. This takes a write lock on the underlying StockLevel rows which is held
     * until the surrounding transaction commits, so that the check and the allocation cannot be
     * interleaved with another checkout for the same ProductVariant.
     *
     * @since 3.7.4 - Added the `options` parameter
     */
    async getAvailableStock(
        ctx: RequestContext,
        productVariantId: ID,
        options?: StockLevelReadOptions,
    ): Promise<AvailableStock> {
        const { stockLocationStrategy } = this.configService.catalogOptions;
        // The locked read bypasses the batching loader: the lock must be taken on this
        // transaction's own query, and its rows must not be shared with other callers.
        const stockLevels = options?.lockStockLevels
            ? await this.getLockedStockLevelsForVariant(ctx, productVariantId)
            : await this.getStockLevelLoader(ctx).load(productVariantId);
        // A caller's variant is only used if it carries `trackInventory`: partially loaded
        // entities (e.g. from a select) would otherwise resolve as INHERIT by accident.
        const productVariant =
            options?.productVariant?.trackInventory != null
                ? options.productVariant
                : await this.getVariantTrackingLoader(ctx).load(productVariantId);
        const usableIds = await this.stockLocationService.getUsableStockLocationIds(
            ctx,
            options?.sellerId ?? null,
        );
        return stockLocationStrategy.getAvailableStock(
            ctx,
            productVariantId,
            stockLevels.filter(level => usableIds.some(id => idsAreEqual(id, level.stockLocationId))),
            productVariant,
        );
    }

    /**
     * @description
     * Whether the ProductVariant can be sold without limit in the active Channel: at least one
     * StockLevel the StockLocationStrategy counts does not track inventory (or there is none and
     * the variant/Channel does not track it). A strategy written before v4.0 does not report this,
     * in which case the variant/Channel setting decides, as it did before StockLevel overrides.
     *
     * @since 4.0.0
     */
    async hasUntrackedStock(
        ctx: RequestContext,
        productVariant: Pick<ProductVariant, 'id' | 'trackInventory'>,
        available?: AvailableStock,
    ): Promise<boolean> {
        const { hasUntrackedStock } =
            available ?? (await this.getAvailableStock(ctx, productVariant.id, { productVariant }));
        if (hasUntrackedStock !== undefined) {
            return hasUntrackedStock;
        }
        return !(await this.isInventoryTracked(ctx, productVariant));
    }

    /**
     * @description
     * Whether inventory is tracked for the ProductVariant in the active Channel, at the given
     * StockLevel when one is passed. Delegates to `StockLocationStrategy.isInventoryTracked` when
     * the configured strategy implements it, else uses {@link resolveTrackInventory}.
     *
     * @since 4.0.0
     */
    async isInventoryTracked(
        ctx: RequestContext,
        productVariant: Pick<ProductVariant, 'id' | 'trackInventory'>,
        stockLevel?: StockLevel,
    ): Promise<boolean> {
        const { stockLocationStrategy } = this.configService.catalogOptions;
        if (typeof stockLocationStrategy.isInventoryTracked === 'function') {
            return stockLocationStrategy.isInventoryTracked(ctx, productVariant, stockLevel);
        }
        return resolveTrackInventory({
            stockLevel: stockLevel?.trackInventory,
            variant: productVariant.trackInventory,
            store: getStockSettings(ctx).trackInventory,
        });
    }

    /**
     * @description
     * Whether inventory is tracked at the given StockLevel in the active Channel. The
     * ProductVariant's setting is read with the batching loader.
     *
     * @since 4.0.0
     */
    async isStockLevelTracked(ctx: RequestContext, stockLevel: StockLevel): Promise<boolean> {
        const productVariant = await this.getVariantTrackingLoader(ctx).load(stockLevel.productVariantId);
        return this.isInventoryTracked(ctx, productVariant, stockLevel);
    }

    /**
     * @description
     * Whether inventory is tracked for the ProductVariant at the given StockLocation. Loads the
     * StockLevel if it exists.
     *
     * @since 4.0.0
     */
    async isInventoryTrackedAtLocation(
        ctx: RequestContext,
        productVariant: Pick<ProductVariant, 'id' | 'trackInventory'>,
        stockLocationId: ID,
    ): Promise<boolean> {
        const stockLevel = await this.connection.getRepository(ctx, StockLevel).findOne({
            where: { productVariantId: productVariant.id, stockLocationId },
            loadEagerRelations: false,
        });
        return this.isInventoryTracked(ctx, productVariant, stockLevel ?? undefined);
    }

    /**
     * Resolving a list of ProductVariants costs one query per variant otherwise, and the Admin
     * API doubles that because `stockOnHand` and `stockAllocated` are separate field resolvers.
     * `cache: false` batches without memoizing, so a write earlier in the request is not masked.
     */
    private getStockLevelLoader(ctx: RequestContext): DataLoader<ID, StockLevel[]> {
        return this.requestCache.get(
            ctx,
            'StockLevelService.stockLevelsByVariantId',
            () =>
                new DataLoader<ID, StockLevel[]>(ids => this.batchLoadStockLevels(ctx, ids as ID[]), {
                    cache: false,
                }),
        );
    }

    /**
     * Batches the `trackInventory` of the variants whose stock is read in one tick (e.g. a list of
     * variants), so the StockLocationStrategy gets it without one query per variant. Keyed per
     * RequestContext and not memoized, like the StockLevel loader, so a change earlier in the
     * request is seen.
     */
    private getVariantTrackingLoader(
        ctx: RequestContext,
    ): DataLoader<ID, Pick<ProductVariant, 'id' | 'trackInventory'>> {
        return this.requestCache.get(
            ctx,
            'StockLevelService.variantTrackingById',
            () =>
                new DataLoader<ID, Pick<ProductVariant, 'id' | 'trackInventory'>>(
                    async ids => {
                        const variants = await this.connection.getRepository(ctx, ProductVariant).find({
                            where: { id: In(this.uniqueIds(ids as ID[])) },
                            select: { id: true, trackInventory: true },
                            loadEagerRelations: false,
                            withDeleted: true,
                        });
                        // An unknown id resolves as INHERIT, so its stock reads as zero as it did
                        // before v4.0, rather than throwing.
                        return ids.map(
                            id =>
                                variants.find(v => idsAreEqual(v.id, id)) ?? {
                                    id,
                                    trackInventory: GlobalFlag.INHERIT,
                                },
                        );
                    },
                    { cache: false },
                ),
        );
    }

    private async batchLoadStockLevels(ctx: RequestContext, ids: ID[]): Promise<StockLevel[][]> {
        const stockLevels = await this.connection.getRepository(ctx, StockLevel).find({
            where: {
                productVariantId: In(this.uniqueIds(ids)),
            },
        });
        return this.groupByVariantId(ids, stockLevels);
    }

    /**
     * Held against the RequestContext which also supplies the channel filter below, so a single
     * loader per ctx cannot mix channels. `cache: false` batches without memoizing, so a write
     * earlier in the request is not masked, for the same reason as `getStockLevelLoader`.
     */
    private getChannelStockLevelsLoader(ctx: RequestContext): DataLoader<ID, StockLevel[]> {
        return this.requestCache.get(
            ctx,
            'StockLevelService.channelStockLevelsByVariantId',
            () =>
                new DataLoader<ID, StockLevel[]>(ids => this.batchLoadChannelStockLevels(ctx, ids as ID[]), {
                    cache: false,
                }),
        );
    }

    private async batchLoadChannelStockLevels(ctx: RequestContext, ids: ID[]): Promise<StockLevel[][]> {
        const stockLevels = await this.connection
            .getRepository(ctx, StockLevel)
            .createQueryBuilder('stockLevel')
            .leftJoinAndSelect('stockLevel.stockLocation', 'stockLocation')
            .leftJoin('stockLocation.channels', 'channel')
            .where('stockLevel.productVariantId IN (:...productVariantIds)', {
                productVariantIds: this.uniqueIds(ids),
            })
            .andWhere('channel.id = :channelId', { channelId: ctx.storeId })
            // An IN (...) query gives no row order guarantee, so sort to keep the order of
            // `stockLevels` stable for API clients.
            .orderBy('stockLevel.stockLocationId', 'ASC')
            .getMany();
        return this.groupByVariantId(ids, stockLevels);
    }

    private uniqueIds(ids: ID[]): ID[] {
        return [...new Map(ids.map(id => [String(id), id])).values()];
    }

    /**
     * Returns one entry per requested id, in the order requested, as a DataLoader batch function
     * must. A variant with no rows gets an empty array.
     */
    private groupByVariantId(ids: ID[], stockLevels: StockLevel[]): StockLevel[][] {
        const byVariantId = new Map<string, StockLevel[]>();
        for (const stockLevel of stockLevels) {
            const key = String(stockLevel.productVariantId);
            const existing = byVariantId.get(key);
            if (existing) {
                existing.push(stockLevel);
            } else {
                byVariantId.set(key, [stockLevel]);
            }
        }
        return ids.map(id => byVariantId.get(String(id)) ?? []);
    }

    /**
     * @description
     * Updates the `stockOnHand` for the given {@link ProductVariant} and {@link StockLocation}.
     * When creating a new StockLevel the initial value is the adjustment delta itself, which may be
     * negative (e.g. a backorder against a variant with a negative `outOfStockThreshold`), so the
     * row stays consistent with the `StockAdjustment` ledger.
     */
    async updateStockOnHandForLocation(
        ctx: RequestContext,
        productVariantId: ID,
        stockLocationId: ID,
        change: number,
    ) {
        const stockLevel = await this.connection.getRepository(ctx, StockLevel).findOne({
            where: {
                productVariantId,
                stockLocationId,
            },
        });
        if (stockLevel) {
            await this.incrementStockLevel(ctx, stockLevel.id, 'stockOnHand', change);
        } else {
            await this.connection.getRepository(ctx, StockLevel).save(
                new StockLevel({
                    productVariantId,
                    stockLocationId,
                    stockOnHand: change,
                    stockAllocated: 0,
                }),
            );
        }
    }

    /**
     * @description
     * Updates the `stockAllocated` for the given {@link ProductVariant} and {@link StockLocation}.
     * `stockAllocated` is clamped at 0 so a release can never produce a negative value. A clamp
     * which fires is logged, since it means more was released than was ever allocated.
     */
    async updateStockAllocatedForLocation(
        ctx: RequestContext,
        productVariantId: ID,
        stockLocationId: ID,
        change: number,
    ) {
        const stockLevel = await this.connection.getRepository(ctx, StockLevel).findOne({
            where: {
                productVariantId,
                stockLocationId,
            },
        });
        if (stockLevel) {
            await this.incrementStockLevel(ctx, stockLevel.id, 'stockAllocated', change);
            if (change < 0) {
                await this.clampStockAllocatedAtZero(
                    ctx,
                    stockLevel.id,
                    productVariantId,
                    stockLocationId,
                    change,
                );
            }
        }
    }

    /**
     * A second atomic statement rather than a clamp computed in JavaScript, for the same reason as
     * `incrementStockLevel`: only the database knows the value the decrement actually produced.
     */
    private async clampStockAllocatedAtZero(
        ctx: RequestContext,
        stockLevelId: ID,
        productVariantId: ID,
        stockLocationId: ID,
        change: number,
    ) {
        const result = await this.connection
            .getRepository(ctx, StockLevel)
            .update({ id: stockLevelId, stockAllocated: LessThan(0) }, { stockAllocated: 0 });
        if (result.affected) {
            Logger.warn(
                `stockAllocated for ProductVariant ${String(productVariantId)} at StockLocation ` +
                    `${String(stockLocationId)} went negative after a change of ${change}; clamped to 0`,
                loggerCtx,
            );
        }
    }

    /**
     * Applies the change with a single atomic SQL statement (`SET column = column + change`),
     * via TypeORM's `Repository.increment()`. The invariant: the stored value must never be
     * computed from a value read earlier in JavaScript, because two overlapping requests would
     * then both start from the same figure and one of the two changes would be lost. A negative
     * change decrements.
     */
    private async incrementStockLevel(
        ctx: RequestContext,
        stockLevelId: ID,
        property: 'stockOnHand' | 'stockAllocated',
        change: number,
    ) {
        await this.connection
            .getRepository(ctx, StockLevel)
            .increment({ id: stockLevelId }, property, change);
    }

    /**
     * @description
     * Takes the write lock of {@link StockLevelService.getLockedStockLevelsForVariant} for each of
     * the given ProductVariants, in a fixed order: duplicates are dropped, the variants are visited
     * in ascending id order and each variant's rows in id order. A transaction which changes the
     * stock of more than one variant should call this once, before its first stock read or write.
     * Two such transactions then take their locks in the same order, so they cannot deadlock, and
     * later stock writes in the transaction meet rows it already holds.
     *
     * A variant which uses the stock of other variants (see {@link StockComponentStrategy}) also
     * locks the StockLevels of its components.
     *
     * Variants which do not track inventory are skipped by default: nothing is checked or counted
     * for them, so locking them would only serialize their checkouts. Pass
     * `{ includeUntrackedVariants: true }` when the transaction derives what it writes from the
     * current `stockOnHand` rather than from a saleable stock check.
     *
     * Degrades like `getLockedStockLevelsForVariant` without a transaction or row lock support.
     *
     * @since 3.7.4
     */
    async lockStockLevelsForVariants(
        ctx: RequestContext,
        productVariantIds: ID[],
        options?: StockLevelLockOptions,
    ): Promise<void> {
        const ids = unique(productVariantIds);
        if (!ids.length) {
            return;
        }
        // A variant which uses the stock of other variants changes their StockLevels
        for (const id of [...ids]) {
            for (const component of await this.getStockComponents(ctx, id)) {
                if (!ids.some(i => idsAreEqual(i, component.productVariantId))) {
                    ids.push(component.productVariantId);
                }
            }
        }
        const idsToLock = options?.includeUntrackedVariants ? ids : await this.getTrackedVariantIds(ctx, ids);
        for (const productVariantId of [...idsToLock].sort(compareIdsForLockOrder)) {
            await this.getLockedStockLevelsForVariant(ctx, productVariantId);
        }
    }

    /**
     * @description
     * The ids of the given ProductVariants which track inventory in the active Channel: at the
     * variant/Channel level, or because one of their StockLevels overrides it to tracked. These
     * are the variants whose StockLevels need locking before a saleable stock check.
     *
     * @since 4.0.0
     */
    async getTrackedVariantIds(ctx: RequestContext, ids: ID[]): Promise<ID[]> {
        const variants = await this.connection.getRepository(ctx, ProductVariant).find({
            where: { id: In(ids) },
            select: { id: true, trackInventory: true },
            loadEagerRelations: false,
        });
        const stockLevels = await this.connection.getRepository(ctx, StockLevel).find({
            where: { productVariantId: In(ids) },
            loadEagerRelations: false,
        });
        const tracked: ID[] = [];
        for (const variant of variants) {
            if (await this.isInventoryTracked(ctx, variant)) {
                tracked.push(variant.id);
                continue;
            }
            for (const level of stockLevels.filter(l => idsAreEqual(l.productVariantId, variant.id))) {
                if (await this.isInventoryTracked(ctx, variant, level)) {
                    tracked.push(variant.id);
                    break;
                }
            }
        }
        return tracked;
    }

    /**
     * @description
     * Returns every {@link StockLevel} of the given {@link ProductVariant}, whatever its
     * {@link StockLocation} or Channel, with a write lock (`SELECT ... FOR UPDATE`) held until
     * the surrounding transaction commits. Use it when the returned figures decide how much
     * stock to allocate and the allocation happens in the same transaction: a second
     * transaction for the same variant waits here until the first commits, then reads the
     * updated `stockAllocated`.
     *
     * The rows are read by the locking statement itself. On MySQL and MariaDB a plain SELECT
     * under REPEATABLE READ keeps returning the transaction's opening snapshot, while a locking
     * read sees the latest committed row.
     *
     * Rows are locked in id order. When locking several variants in one transaction, visit them
     * in a fixed order too, so two transactions cannot take the same locks in opposite order.
     *
     * Without an open transaction, or on a driver without row locks (SQLite, SQL.js), this falls
     * back to an unlocked read and logs a warning once per process.
     *
     * @since 3.7.4
     */
    async getLockedStockLevelsForVariant(ctx: RequestContext, productVariantId: ID): Promise<StockLevel[]> {
        try {
            return await this.connection
                .getRepository(ctx, StockLevel)
                .createQueryBuilder('stockLevel')
                .setLock('pessimistic_write')
                .where('stockLevel.productVariantId = :productVariantId', { productVariantId })
                .orderBy('stockLevel.id', 'ASC')
                .getMany();
        } catch (e: any) {
            // Only the two lock-support errors below are recoverable. Everything else must
            // propagate, in particular MariaDB 11.6+ ER_CHECKREAD ("Record has changed since last
            // read"), which `innodb_snapshot_isolation` raises when this locking read meets a row
            // that changed after the transaction's snapshot. MariaDB has already aborted the
            // transaction at that point, so failing here is the only outcome which is safe for the
            // stock figures: swallowing it and falling back to an unlocked read would hand the
            // caller a stale figure and allow the over-allocation this lock exists to prevent. It is
            // not safe for payments: if a payment was already captured in this transaction, the
            // abort rolls back the order while the charge stands.
            if (
                !(e instanceof LockNotSupportedOnGivenDriverError) &&
                !(e instanceof PessimisticLockTransactionRequiredError)
            ) {
                throw e;
            }
            if (e instanceof PessimisticLockTransactionRequiredError) {
                // The driver supports row locks but no transaction is open, so the lock cannot be
                // taken. The caller may act on the unlocked figure, so say so rather than degrading
                // in silence, but only once: a caller which does this does it on every request.
                if (!this.hasWarnedAboutMissingTransaction) {
                    this.hasWarnedAboutMissingTransaction = true;
                    Logger.warn(
                        'Could not lock the StockLevel rows for ProductVariant ' +
                            `${String(productVariantId)} because no transaction is in progress. ` +
                            'Wrap the call with the @Transaction() resolver decorator, or start a ' +
                            'transaction via TransactionalConnection.withTransaction(). Further ' +
                            'occurrences are not logged.',
                        loggerCtx,
                    );
                }
            } else if (!this.hasWarnedAboutMissingRowLockSupport) {
                // A driver without row locks is a property of the deployment, so this branch is
                // taken for the whole life of the server. Warn once rather than on every checkout.
                this.hasWarnedAboutMissingRowLockSupport = true;
                Logger.warn(
                    'The configured database driver does not support row locking, so the saleable ' +
                        'stock check cannot be held across the allocation which follows it. ' +
                        'Concurrent checkouts of the same ProductVariant can still allocate more ' +
                        'units than are in stock. This is expected on SQLite and SQL.js. Use ' +
                        'PostgreSQL, MySQL or MariaDB in production.',
                    loggerCtx,
                );
            }
            // SQLite and SQL.js have no row locks. Fall back to an unlocked read: on SQLite writes
            // are serialized by the engine itself, and without a transaction there is nothing for
            // the lock to be held for.
            return this.connection.getRepository(ctx, StockLevel).find({
                where: {
                    productVariantId,
                },
            });
        }
    }
}
