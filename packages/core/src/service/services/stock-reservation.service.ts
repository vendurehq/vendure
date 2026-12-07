import { Injectable } from '@nestjs/common';
import { DeletionResponse, DeletionResult, OrderType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import DataLoader from 'dataloader';
import { In, LessThanOrEqual, MoreThan } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { Instrument } from '../../common/instrument-decorator';
import { idsAreEqual } from '../../common/utils';
import { resolveOutOfStockThreshold } from '../../config/catalog/out-of-stock-threshold';
import { getStockSettings } from '../../config/catalog/stock-settings';
import { ConfigService } from '../../config/config.service';
import { NoStockReservationStrategy } from '../../config/order/no-stock-reservation-strategy';
import { readsSellerRowsOnly } from '../../connection/seller-read-scope';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Customer } from '../../entity/customer/customer.entity';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { StockReservation } from '../../entity/stock-reservation/stock-reservation.entity';
import { RequestContextService } from '../helpers/request-context/request-context.service';
import { getStoreIdOfRead } from '../helpers/utils/owner-scope';

import { StockLevelReadOptions, StockLevelService } from './stock-level.service';

/**
 * @description
 * Options for {@link StockReservationService.getReservedQuantity}.
 *
 * @docsCategory services
 * @since 4.0.0
 */
export interface ReservedQuantityOptions {
    /**
     * @description
     * Only count the reservations of the offer of this {@link Seller}, or of the shop's own offer
     * when `null`. When omitted, the reservations of every offer count, or in a Seller context
     * those of its Seller.
     */
    sellerId?: ID | null;
    /**
     * @description
     * The reservations of this Order do not count.
     */
    excludeOrderId?: ID;
}

/**
 * @description
 * The input of {@link StockReservationService.holdStock}.
 *
 * @docsCategory services
 * @since 4.0.0
 */
export interface HoldStockInput {
    /**
     * @description
     * A key which identifies the hold, for example `quote:42`. Holding stock again with the same
     * key replaces the hold, and {@link StockReservationService.releaseHold} releases it.
     */
    holder: string;
    /**
     * @description
     * When the hold stops counting.
     */
    expiresAt: Date;
    lines: Array<{
        productVariantId: ID;
        /**
         * @description
         * The {@link Seller} of the offer, or `null` (the default) for the shop's own offer.
         */
        sellerId?: ID | null;
        quantity: number;
    }>;
}

/**
 * @description
 * The result for one line of {@link StockReservationService.holdStock}.
 *
 * @docsCategory services
 * @since 4.0.0
 */
export interface HeldStock {
    productVariantId: ID;
    sellerId: ID | null;
    requested: number;
    /**
     * @description
     * The units which are held: the requested quantity, or less when there is not enough
     * saleable stock. A ProductVariant which does not track inventory is never held, and its
     * `held` is the requested quantity, since its stock has no limit.
     */
    held: number;
}

/**
 * @description
 * The stock which a quantity of an OrderLine reserves.
 *
 * @docsCategory services
 * @since 4.0.0
 */
export interface StockToReserve {
    productVariantId: ID;
    sellerId: ID | null;
    quantity: number;
}

/**
 * A reservation which an Order line asks for, before it is checked against the saleable stock.
 */
interface WantedReservation extends StockToReserve {
    orderLineId: ID;
    expiresAt: Date;
    existing?: StockReservation;
}

/**
 * @description
 * Reads and writes {@link StockReservation}s, and works out the saleable stock of a
 * {@link ProductVariant} with them.
 *
 * The reservations of the lines of an active Order follow the configured
 * {@link StockReservationStrategy}. Plugins hold stock outside an Order with
 * {@link StockReservationService.holdStock}, for example for an accepted quote.
 *
 * A new or larger reservation is only written under the write lock of the StockLevel rows of its
 * ProductVariant (see {@link StockLevelService.lockStockLevelsForVariants}), after the saleable
 * stock has been read under the same lock. Two transactions therefore cannot reserve the same last
 * unit. A smaller reservation, or a release, only frees stock, and needs no lock.
 *
 * A reservation is active while its `expiresAt` is in the future. Every read compares it, so an
 * expired reservation stops counting before the scheduled cleanup task deletes it.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
@Instrument()
export class StockReservationService {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private stockLevelService: StockLevelService,
        private requestCache: RequestContextCacheService,
        private requestContextService: RequestContextService,
    ) {}

    /**
     * @description
     * Returns the number of saleable units of the offer of the ProductVariant: its `stockOnHand`,
     * less its `stockAllocated`, its `outOfStockThreshold` and the active reservations of the
     * offer. The reservations of `options.orderId` do not count, so an Order does not compete with
     * its own reservations. A ProductVariant which does not track inventory returns
     * `Number.MAX_SAFE_INTEGER`.
     *
     * `ProductVariantService.getSaleableStockLevel()` returns the same figure.
     */
    async getSaleableStock(
        ctx: RequestContext,
        variant: ProductVariant,
        options?: StockLevelReadOptions,
    ): Promise<number> {
        const available = await this.stockLevelService.getAvailableStock(ctx, variant.id, {
            ...options,
            productVariant: variant,
        });
        if (await this.stockLevelService.hasUntrackedStock(ctx, variant, available)) {
            return Number.MAX_SAFE_INTEGER;
        }
        const reserved = await this.getReservedQuantity(ctx, variant.id, {
            sellerId: options?.sellerId ?? null,
            excludeOrderId: options?.orderId,
        });
        return (
            available.stockOnHand -
            available.stockAllocated -
            resolveOutOfStockThreshold(variant, getStockSettings(ctx)) -
            reserved
        );
    }

    /**
     * @description
     * Returns the number of units of the ProductVariant which active reservations hold. The
     * requests made in the same tick are batched into one query.
     */
    async getReservedQuantity(
        ctx: RequestContext,
        productVariantId: ID,
        options: ReservedQuantityOptions = {},
    ): Promise<number> {
        const sellerOptions =
            options.sellerId === undefined && readsSellerRowsOnly(ctx)
                ? { ...options, sellerId: ctx.sellerId }
                : options;
        return this.getReservedQuantityLoader(ctx, sellerOptions).load(productVariantId);
    }

    /**
     * @description
     * Returns the active reservations of the ProductVariant, of every offer, soonest to expire
     * first. In a Seller context, only those of its Seller.
     */
    async getActiveReservationsForVariant(
        ctx: RequestContext,
        productVariantId: ID,
    ): Promise<StockReservation[]> {
        return this.connection.getRepository(ctx, StockReservation).find({
            where: { productVariantId, expiresAt: MoreThan(new Date()), ...this.sellerRowsWhere(ctx) },
            order: { expiresAt: 'ASC', id: 'ASC' },
        });
    }

    /**
     * @description
     * Returns the active reservations of the OrderLine. The requests made in the same tick are
     * batched into one query.
     */
    async getActiveReservationsForOrderLine(
        ctx: RequestContext,
        orderLineId: ID,
    ): Promise<StockReservation[]> {
        const loader = this.requestCache.get(
            ctx,
            'StockReservationService.activeByOrderLineId',
            () =>
                new DataLoader<ID, StockReservation[]>(
                    async ids => {
                        const rows = await this.connection.getRepository(ctx, StockReservation).find({
                            where: {
                                orderLineId: In(this.uniqueIds(ids as ID[])),
                                expiresAt: MoreThan(new Date()),
                            },
                        });
                        return ids.map(id => rows.filter(row => idsAreEqual(row.orderLineId, id)));
                    },
                    { cache: false },
                ),
        );
        return loader.load(orderLineId);
    }

    /**
     * @description
     * The stock which the given quantity of the OrderLine reserves: by default that quantity of the
     * line's own ProductVariant, in the offer of the line. This is the one place which maps an
     * OrderLine to the stock it reserves.
     */
    getStockToReserve(orderLine: OrderLine, quantity: number): StockToReserve[] {
        return [
            {
                productVariantId: orderLine.productVariantId,
                sellerId: orderLine.sellerId ?? null,
                quantity,
            },
        ];
    }

    /**
     * @description
     * Takes the StockLevel locks which an edit of an active Order needs before its saleable stock
     * check, when the configured {@link StockReservationStrategy} reserves stock: the check and the
     * reservation which follows it must happen under the same lock. Lock all the ProductVariants
     * of the edit in one call, before the first check, to keep the shared lock order.
     */
    async lockStockForOrderEdit(ctx: RequestContext, productVariantIds: ID[]): Promise<void> {
        if (!this.reservesStock()) {
            return;
        }
        await this.stockLevelService.lockStockLevelsForVariants(ctx, productVariantIds);
    }

    /**
     * @description
     * Brings the reservations of the Order in line with its lines, as the configured
     * {@link StockReservationStrategy} asks. Each reservation gets the expiry which the strategy
     * returns now, so each call restarts the hold. A new reservation, a larger one, or one which
     * had expired, is limited to the saleable stock, read under the StockLevel lock. An Order
     * which is not active (a Draft, or a placed Order) and a seller Order reserve nothing.
     */
    async updateOrderReservations(ctx: RequestContext, order: Order): Promise<void> {
        if (!this.reservesStock() || !order.active || order.type === OrderType.Seller) {
            return;
        }
        const stockCtx = ctx.isGlobal ? await this.requestContextService.forOrder(ctx, order.id) : ctx;
        const wanted = await this.getWantedReservations(stockCtx, order);
        const existing = await this.connection
            .getRepository(ctx, StockReservation)
            .find({ where: { orderId: order.id } });
        const key = (orderLineId: ID | null | undefined, productVariantId: ID) =>
            `${orderLineId}:${productVariantId}`;
        const existingByKey = new Map(existing.map(row => [key(row.orderLineId, row.productVariantId), row]));
        for (const want of wanted) {
            want.existing = existingByKey.get(key(want.orderLineId, want.productVariantId));
            existingByKey.delete(key(want.orderLineId, want.productVariantId));
        }
        const unwanted = [...existingByKey.values()];
        if (unwanted.length) {
            await this.connection.bulkDelete(ctx, StockReservation, { id: In(unwanted.map(row => row.id)) });
        }
        const now = new Date();
        const needsCheck = (want: WantedReservation) =>
            !want.existing || want.existing.expiresAt <= now || want.quantity > want.existing.quantity;
        const checkedVariantIds = unique(wanted.filter(needsCheck).map(want => want.productVariantId));
        await this.stockLevelService.lockStockLevelsForVariants(stockCtx, checkedVariantIds);
        const remainingByOffer = await this.getRemainingStock(
            stockCtx,
            order.id,
            wanted.filter(want => checkedVariantIds.some(id => idsAreEqual(id, want.productVariantId))),
        );
        for (const want of [...wanted].sort((a, b) => Number(needsCheck(a)) - Number(needsCheck(b)))) {
            const offerKey = this.offerKey(want.productVariantId, want.sellerId);
            const remaining = remainingByOffer.get(offerKey);
            let quantity = want.quantity;
            if (remaining !== undefined) {
                quantity = Math.max(0, Math.min(quantity, remaining));
                remainingByOffer.set(offerKey, remaining - quantity);
            }
            await this.saveReservation(ctx, order.id, want, quantity);
        }
    }

    /**
     * @description
     * Releases every reservation of the Order.
     */
    async releaseOrderReservations(ctx: RequestContext, orderId: ID): Promise<void> {
        await this.connection.bulkDelete(ctx, StockReservation, { orderId });
    }

    /**
     * @description
     * Releases the reservations of the given OrderLines.
     */
    async releaseOrderLineReservations(ctx: RequestContext, orderLineIds: ID[]): Promise<void> {
        const ids = unique(orderLineIds);
        if (!ids.length) {
            return;
        }
        await this.connection.bulkDelete(ctx, StockReservation, { orderLineId: In(ids) });
    }

    /**
     * @description
     * Holds stock outside an Order until `expiresAt`, for example for an accepted quote. An
     * earlier hold with the same `holder` is replaced. Each line holds at most the saleable stock
     * of its offer, read under the StockLevel lock: check `held` in the result.
     *
     * To turn a hold into an Order, release the hold with {@link StockReservationService.releaseHold}
     * before the lines are added to the Order, in the same transaction. Otherwise the new Order
     * competes with the hold for the same units.
     */
    async holdStock(ctx: RequestContext, input: HoldStockInput): Promise<HeldStock[]> {
        return this.connection.withTransaction(ctx, async txCtx => {
            const repository = this.connection.getRepository(txCtx, StockReservation);
            await this.connection.bulkDelete(txCtx, StockReservation, { holder: input.holder });
            const lines = input.lines.map(line => ({ ...line, sellerId: line.sellerId ?? null }));
            await this.stockLevelService.lockStockLevelsForVariants(
                txCtx,
                lines.map(line => line.productVariantId),
            );
            const remainingByOffer = await this.getRemainingStock(txCtx, undefined, lines);
            const results: HeldStock[] = [];
            for (const line of lines) {
                const offerKey = this.offerKey(line.productVariantId, line.sellerId);
                const remaining = remainingByOffer.get(offerKey);
                if (remaining === undefined) {
                    results.push({
                        productVariantId: line.productVariantId,
                        sellerId: line.sellerId,
                        requested: line.quantity,
                        held: line.quantity,
                    });
                    continue;
                }
                const held = Math.max(0, Math.min(line.quantity, remaining));
                remainingByOffer.set(offerKey, remaining - held);
                if (held > 0) {
                    await repository.save(
                        new StockReservation({
                            productVariantId: line.productVariantId,
                            sellerId: line.sellerId,
                            holder: input.holder,
                            quantity: held,
                            expiresAt: input.expiresAt,
                        }),
                    );
                }
                results.push({
                    productVariantId: line.productVariantId,
                    sellerId: line.sellerId,
                    requested: line.quantity,
                    held,
                });
            }
            return results;
        });
    }

    /**
     * @description
     * Releases the hold with the given `holder`.
     */
    async releaseHold(ctx: RequestContext, holder: string): Promise<void> {
        await this.connection.bulkDelete(ctx, StockReservation, { holder });
    }

    /**
     * @description
     * Releases one reservation, whether it belongs to an OrderLine or to a hold. A released
     * reservation of an active Order comes back when the cart changes next, if there is stock.
     * The ProductVariant of the reservation must be in the active Store. In a Seller context, the
     * reservation must be of its Seller.
     */
    async release(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const reservation = await this.findOne(ctx, id);
        if (!reservation) {
            return { result: DeletionResult.NOT_DELETED, message: `No StockReservation with the id ${id}` };
        }
        await this.connection.bulkDelete(ctx, StockReservation, { id: reservation.id });
        return { result: DeletionResult.DELETED };
    }

    /**
     * @description
     * Returns the reservation if its ProductVariant is in the active Store. In a Seller context,
     * only a reservation of its Seller.
     */
    async findOne(ctx: RequestContext, id: ID): Promise<StockReservation | undefined> {
        const reservation = await this.connection.getRepository(ctx, StockReservation).findOne({
            where: { id, ...this.sellerRowsWhere(ctx) },
        });
        if (!reservation) {
            return undefined;
        }
        const variant = await this.connection.findOneInChannel(
            ctx,
            ProductVariant,
            reservation.productVariantId,
            getStoreIdOfRead(ctx),
        );
        return variant ? reservation : undefined;
    }

    /**
     * @description
     * Deletes up to `batchSize` expired reservations at a time, until none is left, and returns
     * how many were deleted. Expired reservations do not count either way: this only keeps the
     * table small.
     */
    async deleteExpired(ctx: RequestContext, batchSize = 1000): Promise<number> {
        const repository = this.connection.getRepository(ctx, StockReservation);
        const now = new Date();
        let deleted = 0;
        for (;;) {
            const expired = await repository.find({
                select: { id: true },
                where: { expiresAt: LessThanOrEqual(now) },
                take: batchSize,
            });
            if (!expired.length) {
                return deleted;
            }
            await this.connection.bulkDelete(ctx, StockReservation, { id: In(expired.map(row => row.id)) });
            deleted += expired.length;
        }
    }

    private reservesStock(): boolean {
        return !(
            this.configService.orderOptions.stockReservationStrategy instanceof NoStockReservationStrategy
        );
    }

    private async getWantedReservations(ctx: RequestContext, order: Order): Promise<WantedReservation[]> {
        const { stockReservationStrategy } = this.configService.orderOptions;
        if (order.customerId && order.customer === undefined) {
            order.customer =
                (await this.connection.getRepository(ctx, Customer).findOne({
                    where: { id: order.customerId },
                })) ?? undefined;
        }
        const wanted: WantedReservation[] = [];
        for (const line of order.lines) {
            if (line.quantity <= 0) {
                continue;
            }
            const reservation = await stockReservationStrategy.getReservation(ctx, order, line);
            const quantity = Math.min(reservation?.quantity ?? 0, line.quantity);
            if (!reservation || quantity <= 0) {
                continue;
            }
            for (const stock of this.getStockToReserve(line, quantity)) {
                wanted.push({ ...stock, orderLineId: line.id, expiresAt: reservation.expiresAt });
            }
        }
        if (!wanted.length) {
            return wanted;
        }
        const trackedIds = await this.stockLevelService.getTrackedVariantIds(
            ctx,
            unique(wanted.map(want => want.productVariantId)),
        );
        return wanted.filter(want => trackedIds.some(id => idsAreEqual(id, want.productVariantId)));
    }

    /**
     * The saleable stock of each offer of the given lines, the reservations of `orderId` excluded.
     * An offer which does not track inventory is left out: it has no limit.
     */
    private async getRemainingStock(
        ctx: RequestContext,
        orderId: ID | undefined,
        lines: Array<{ productVariantId: ID; sellerId: ID | null }>,
    ): Promise<Map<string, number>> {
        const remaining = new Map<string, number>();
        const variantIds = unique(lines.map(line => line.productVariantId));
        if (!variantIds.length) {
            return remaining;
        }
        const variants = await this.connection.getRepository(ctx, ProductVariant).find({
            where: { id: In(variantIds) },
            loadEagerRelations: false,
        });
        for (const line of lines) {
            const offerKey = this.offerKey(line.productVariantId, line.sellerId);
            const variant = variants.find(v => idsAreEqual(v.id, line.productVariantId));
            if (remaining.has(offerKey) || !variant) {
                continue;
            }
            const saleable = await this.getSaleableStock(ctx, variant, { sellerId: line.sellerId, orderId });
            if (saleable < Number.MAX_SAFE_INTEGER) {
                remaining.set(offerKey, saleable);
            }
        }
        return remaining;
    }

    private async saveReservation(
        ctx: RequestContext,
        orderId: ID,
        want: WantedReservation,
        quantity: number,
    ): Promise<void> {
        const repository = this.connection.getRepository(ctx, StockReservation);
        if (quantity <= 0) {
            if (want.existing) {
                await this.connection.bulkDelete(ctx, StockReservation, { id: want.existing.id });
            }
            return;
        }
        if (want.existing) {
            await this.connection.bulkUpdate(
                ctx,
                StockReservation,
                { id: want.existing.id },
                { quantity, expiresAt: want.expiresAt },
            );
            return;
        }
        await repository.save(
            new StockReservation({
                productVariantId: want.productVariantId,
                sellerId: want.sellerId,
                orderId,
                orderLineId: want.orderLineId,
                quantity,
                expiresAt: want.expiresAt,
            }),
        );
    }

    private getReservedQuantityLoader(
        ctx: RequestContext,
        options: ReservedQuantityOptions,
    ): DataLoader<ID, number> {
        const sellerKey = options.sellerId === undefined ? '*' : String(options.sellerId);
        return this.requestCache.get(
            ctx,
            `StockReservationService.reserved:${sellerKey}:${String(options.excludeOrderId ?? '')}`,
            () =>
                new DataLoader<ID, number>(ids => this.batchLoadReservedQuantity(ctx, ids as ID[], options), {
                    cache: false,
                }),
        );
    }

    private async batchLoadReservedQuantity(
        ctx: RequestContext,
        ids: ID[],
        options: ReservedQuantityOptions,
    ): Promise<number[]> {
        const qb = this.connection
            .getRepository(ctx, StockReservation)
            .createQueryBuilder('reservation')
            .select('reservation.productVariantId', 'productVariantId')
            .addSelect('SUM(reservation.quantity)', 'quantity')
            .where('reservation.productVariantId IN (:...ids)', { ids: this.uniqueIds(ids) })
            .andWhere('reservation.expiresAt > :now', { now: new Date() })
            .groupBy('reservation.productVariantId');
        if (options.sellerId === null) {
            qb.andWhere('reservation.sellerId IS NULL');
        } else if (options.sellerId !== undefined) {
            qb.andWhere('reservation.sellerId = :sellerId', { sellerId: options.sellerId });
        }
        if (options.excludeOrderId != null) {
            qb.andWhere('(reservation.orderId IS NULL OR reservation.orderId != :excludeOrderId)', {
                excludeOrderId: options.excludeOrderId,
            });
        }
        const rows = await qb.getRawMany<{ productVariantId: ID; quantity: string | number }>();
        return ids.map(id => {
            const row = rows.find(r => idsAreEqual(r.productVariantId, id));
            return row ? Number(row.quantity) : 0;
        });
    }

    /**
     * A Seller context reads only the reservations of its Seller.
     */
    private sellerRowsWhere(ctx: RequestContext): { sellerId?: ID } {
        return readsSellerRowsOnly(ctx) ? { sellerId: ctx.sellerId } : {};
    }

    private offerKey(productVariantId: ID, sellerId: ID | null): string {
        return `${String(productVariantId)}:${String(sellerId ?? '')}`;
    }

    private uniqueIds(ids: ID[]): ID[] {
        return [...new Map(ids.map(id => [String(id), id])).values()];
    }
}
