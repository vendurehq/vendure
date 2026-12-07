import { Injectable } from '@nestjs/common';
import {
    OrderLineInput,
    Permission,
    StockLevelInput,
    StockMovementListOptions,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { In } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { Instrument } from '../../common/instrument-decorator';
import { idsAreEqual } from '../../common/utils';
import { StockComponent } from '../../config/catalog/stock-component-strategy';
import { LocationWithQuantity } from '../../config/catalog/stock-location-strategy';
import { Logger } from '../../config/logger/vendure-logger';
import { ShippingCalculator } from '../../config/shipping-method/shipping-calculator';
import { ShippingEligibilityChecker } from '../../config/shipping-method/shipping-eligibility-checker';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { Order } from '../../entity/order/order.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { ShippingMethod } from '../../entity/shipping-method/shipping-method.entity';
import { StockLevel } from '../../entity/stock-level/stock-level.entity';
import { StockLocation } from '../../entity/stock-location/stock-location.entity';
import { Allocation } from '../../entity/stock-movement/allocation.entity';
import { Cancellation } from '../../entity/stock-movement/cancellation.entity';
import { Release } from '../../entity/stock-movement/release.entity';
import { Sale } from '../../entity/stock-movement/sale.entity';
import { StockAdjustment } from '../../entity/stock-movement/stock-adjustment.entity';
import { StockMovement } from '../../entity/stock-movement/stock-movement.entity';
import { EventBus } from '../../event-bus/event-bus';
import { StockMovementEvent } from '../../event-bus/events/stock-movement-event';
import { StockShortfall, StockShortfallEvent } from '../../event-bus/events/stock-shortfall-event';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { OwnerAccessChecker } from '../helpers/owner-access-checker/owner-access-checker';
import { RequestContextService } from '../helpers/request-context/request-context.service';
import { OrderLineStockLedger } from '../helpers/utils/order-line-stock-ledger';

import { ChannelService } from './channel.service';
import { StockLevelService } from './stock-level.service';
import { StockLocationService } from './stock-location.service';
import { StockReservationService } from './stock-reservation.service';

const loggerCtx = 'StockMovementService';

/**
 * The stock of one component of an OrderLine: its ProductVariant, the units of it which one unit
 * of the line uses, and the OrderLine as the StockLocationStrategy sees it for this component.
 */
interface StockPart {
    variant: ProductVariant;
    perUnit: number;
    orderLine: OrderLine;
    /** The line uses the stock of its own ProductVariant. */
    ownStock: boolean;
}

/**
 * @description
 * Contains methods relating to {@link StockMovement} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class StockMovementService {
    shippingEligibilityCheckers: ShippingEligibilityChecker[];
    shippingCalculators: ShippingCalculator[];
    private activeShippingMethods: ShippingMethod[];

    constructor(
        private connection: TransactionalConnection,
        private listQueryBuilder: ListQueryBuilder,
        private channelService: ChannelService,
        private stockLevelService: StockLevelService,
        private eventBus: EventBus,
        private stockLocationService: StockLocationService,
        private requestContextService: RequestContextService,
        private ownerAccessChecker: OwnerAccessChecker,
        private stockReservationService: StockReservationService,
        private requestCache: RequestContextCacheService,
    ) {}

    /**
     * @description
     * Returns a {@link PaginatedList} of all StockMovements associated with the specified ProductVariant.
     */
    getStockMovementsByProductVariantId(
        ctx: RequestContext,
        productVariantId: ID,
        options?: StockMovementListOptions,
    ): Promise<PaginatedList<StockMovement>> {
        const qb = this.listQueryBuilder
            .build<StockMovement>(StockMovement as any, options, { ctx })
            .leftJoin('stockmovement.productVariant', 'productVariant')
            .andWhere('productVariant.id = :productVariantId', { productVariantId });

        if (options?.type) {
            qb.andWhere('stockmovement.type = :type', { type: options.type });
        }

        return qb.getManyAndCount().then(([items, totalItems]) => ({
            items,
            totalItems,
        }));
    }

    /**
     * @description
     * Adjusts the stock level of the ProductVariant, creating a new {@link StockAdjustment} entity
     * in the process.
     *
     * The `stockOnHand` of the input is absolute, but the write which applies it is a relative
     * `stockOnHand + delta`, so the current value is read under a write lock held until the
     * surrounding transaction commits. Two concurrent adjustments of the same ProductVariant
     * therefore serialize, and the stored value is the one the later of the two asked for.
     *
     * When adjusting more than one ProductVariant in a transaction, call
     * {@link StockLevelService.lockStockLevelsForVariants} for the whole set first, with
     * `{ includeUntrackedVariants: true }`, so the locks are taken in the shared order.
     */
    async adjustProductVariantStock(
        ctx: RequestContext,
        productVariantId: ID,
        stockOnHandNumberOrInput: number | StockLevelInput[],
    ): Promise<StockAdjustment[]> {
        // Run inside a transaction for the same reason as `createAllocationsForOrderLines`: the
        // locked read below needs one, and a caller from a non-transactional context (the
        // FastImporterService, a job-queue processor, a stand-alone script) would otherwise fall
        // back to an unlocked read. It also makes the StockAdjustment ledger row and the StockLevel
        // write atomic. Nested transactions join the existing one, so the `@Transaction()`-wrapped
        // API paths are unaffected.
        return this.connection.withTransaction(ctx, async txCtx => {
            let stockOnHandInputs: StockLevelInput[];
            if (typeof stockOnHandNumberOrInput === 'number') {
                const defaultStockLocation = await this.stockLocationService.defaultStockLocation(txCtx);
                stockOnHandInputs = [
                    { stockLocationId: defaultStockLocation.id, stockOnHand: stockOnHandNumberOrInput },
                ];
            } else {
                stockOnHandInputs = stockOnHandNumberOrInput;
            }
            // One locked read for every location of this variant, before the first delta is
            // computed. It must be the locking read rather than a plain one: on MySQL and MariaDB a
            // plain SELECT under REPEATABLE READ returns the transaction's opening snapshot, which
            // for a transaction that waited on the lock is the value from before the other
            // adjustment committed.
            const lockedStockLevels = await this.stockLevelService.getLockedStockLevelsForVariant(
                txCtx,
                productVariantId,
            );
            // Keyed by stock location, so that two inputs for the same location in one call each
            // apply their delta to the value the previous one produced, rather than both to the
            // value read above.
            const stockOnHandByLocation = new Map<string, number>(
                lockedStockLevels.map(level => [String(level.stockLocationId), level.stockOnHand]),
            );
            const adjustments: StockAdjustment[] = [];
            for (const input of stockOnHandInputs) {
                const locationKey = String(input.stockLocationId);
                if (!stockOnHandByLocation.has(locationKey)) {
                    // No row for this location yet, so there is nothing to lock and nothing stale.
                    // `getStockLevel` creates it with a `stockOnHand` of 0.
                    const created = await this.stockLevelService.getStockLevel(
                        txCtx,
                        productVariantId,
                        input.stockLocationId,
                    );
                    stockOnHandByLocation.set(locationKey, created.stockOnHand);
                }
                const level = lockedStockLevels.find(l =>
                    idsAreEqual(l.stockLocationId, input.stockLocationId),
                );
                const changesStock =
                    input.stockOnHand != null && input.stockOnHand !== stockOnHandByLocation.get(locationKey);
                const changesTracking =
                    input.trackInventory != null && input.trackInventory !== level?.trackInventory;
                // Clients such as the Dashboard send every StockLevel, so only changes need the owner.
                if (changesStock || changesTracking) {
                    await this.assertCanEditStockAt(txCtx, input.stockLocationId);
                }
                if (input.trackInventory != null) {
                    await this.connection
                        .getRepository(txCtx, StockLevel)
                        .update(
                            { productVariantId, stockLocationId: input.stockLocationId },
                            { trackInventory: input.trackInventory },
                        );
                }
                if (input.stockOnHand == null) {
                    // Only the tracking setting changes; there is no stock to adjust.
                    continue;
                }
                // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                const oldStockLevel = stockOnHandByLocation.get(locationKey)!;
                const newStockLevel = input.stockOnHand;
                if (oldStockLevel === newStockLevel) {
                    continue;
                }
                const delta = newStockLevel - oldStockLevel;
                stockOnHandByLocation.set(locationKey, newStockLevel);
                const adjustment = await this.connection.getRepository(txCtx, StockAdjustment).save(
                    new StockAdjustment({
                        // An adjustment always changes stockOnHand, whatever the tracking setting.
                        tracked: true,
                        quantity: delta,
                        stockLocation: { id: input.stockLocationId },
                        productVariant: { id: productVariantId },
                    }),
                );
                await this.stockLevelService.updateStockOnHandForLocation(
                    txCtx,
                    productVariantId,
                    input.stockLocationId,
                    delta,
                );
                await this.eventBus.publish(new StockMovementEvent(txCtx, [adjustment]));
                adjustments.push(adjustment);
            }

            return adjustments;
        });
    }

    /**
     * The stock of a StockLocation which has an owner is edited only by the owner.
     */
    private async assertCanEditStockAt(ctx: RequestContext, stockLocationId: ID) {
        if (ctx.apiType !== 'admin') {
            return;
        }
        const location = await this.connection.getEntityOrThrow(ctx, StockLocation, stockLocationId, {
            loadEagerRelations: false,
        });
        const permissions = [Permission.UpdateStockLocation];
        await this.ownerAccessChecker.assertCanEditOrUnmigrated(ctx, location, permissions);
    }

    /**
     * @description
     * Creates a new {@link Allocation} for each OrderLine in the Order. For ProductVariants
     * which are configured to track stock levels, the `ProductVariant.stockAllocated` value is
     * increased, indicating that this quantity of stock is allocated and cannot be sold.
     */
    async createAllocationsForOrder(ctx: RequestContext, order: Order): Promise<Allocation[]> {
        const lines = order.lines.map(orderLine => ({
            orderLineId: orderLine.id,
            quantity: orderLine.quantity,
        }));
        return this.createAllocationsForOrderLines(ctx, lines);
    }

    /**
     * @description
     * Creates a new {@link Allocation} for each of the given OrderLines. For ProductVariants
     * which are configured to track stock levels, the `ProductVariant.stockAllocated` value is
     * increased, indicating that this quantity of stock is allocated and cannot be sold.
     */
    async createAllocationsForOrderLines(
        ctx: RequestContext,
        lines: OrderLineInput[],
    ): Promise<Allocation[]> {
        // Run inside a transaction so that the per-variant pessimistic locks taken during
        // allocation (see MultiChannelStockLocationStrategy.forAllocation) are valid and held until
        // commit. Without this, a caller from a non-transactional context (a job-queue processor or
        // a stand-alone script calling e.g. `orderService.transitionToState`) would trigger
        // TypeORM's `PessimisticLockTransactionRequiredError` on every driver. Nested transactions
        // join the existing one, so the core API paths (already `@Transaction`-wrapped) are unaffected.
        return this.connection.withTransaction(ctx, async txCtx => {
            const allocations: Allocation[] = [];
            // A single batch can contain lines from more than one Order: `Fulfillment.orders` is a
            // many-to-many relation and `default-fulfillment-process` re-allocates a cancelled
            // fulfillment's lines in one call. Shortfalls are therefore grouped by the Order the
            // shortfalling line belongs to, so each StockShortfallEvent references the right Order.
            const shortfallsByOrder = new Map<ID, { order: Order; shortfalls: StockShortfall[] }>();
            const orderContexts = new Map<string, RequestContext>();
            const orderLinesToAllocate = await Promise.all(
                lines.map(async ({ orderLineId, quantity }) => ({
                    orderLine: await this.connection.getEntityOrThrow(txCtx, OrderLine, orderLineId, {
                        relations: ['order'],
                    }),
                    quantity,
                })),
            );
            // Lock the variants which are tracked in the Channel of the Order they are allocated
            // for, which need not be the Channel of whoever triggered the allocation. One sorted
            // lock call for the whole batch keeps the shared lock order.
            const trackedVariantIds: ID[] = [];
            for (const { orderLine } of orderLinesToAllocate) {
                const orderCtx = await this.getOrderContext(txCtx, orderLine.order.id, orderContexts);
                const components = await this.getLineComponents(ctx, orderCtx, orderLine);
                trackedVariantIds.push(
                    ...(await this.stockLevelService.getTrackedVariantIds(
                        orderCtx,
                        components.map(c => c.productVariantId),
                    )),
                );
            }
            await this.stockLevelService.lockStockLevelsForVariants(txCtx, trackedVariantIds, {
                includeUntrackedVariants: true,
            });

            for (const { orderLine, quantity: lineQuantity } of orderLinesToAllocate) {
                // Stock decisions follow the Order's Channel, not the Channel of whoever triggered
                // the allocation (e.g. an Administrator adding a payment from the default Channel).
                const orderCtx = await this.getOrderContext(txCtx, orderLine.order.id, orderContexts);
                const parts = await this.getStockParts(ctx, orderCtx, orderLine);
                for (const part of parts) {
                    const productVariant = part.variant;
                    const quantity = lineQuantity * part.perUnit;
                    const allocationLocations = await this.stockLocationService.getAllocationLocations(
                        orderCtx,
                        part.orderLine,
                        quantity,
                    );
                    const allocatedForLine = allocationLocations.reduce((sum, l) => sum + l.quantity, 0);
                    // Stock can only fall short if none of the StockLevels the Order's Channel can
                    // allocate from is untracked. Resolved per StockLevel, so a StockLevel set to
                    // TRUE on an otherwise untracked variant still reports its shortfall.
                    if (
                        allocatedForLine < quantity &&
                        !(await this.stockLevelService.hasUntrackedStock(orderCtx, productVariant))
                    ) {
                        const shortfall: StockShortfall = {
                            productVariantId: productVariant.id,
                            orderLineId: orderLine.id,
                            requested: quantity,
                            allocated: allocatedForLine,
                        };
                        const group = shortfallsByOrder.get(orderLine.order.id);
                        if (group) {
                            group.shortfalls.push(shortfall);
                        } else {
                            shortfallsByOrder.set(orderLine.order.id, {
                                order: orderLine.order,
                                shortfalls: [shortfall],
                            });
                        }
                    }
                    for (const allocationLocation of allocationLocations) {
                        // Recorded on the Allocation, so that the Release or Sale which later
                        // consumes it does the opposite of what was done here, even if
                        // `trackInventory` has changed in the meantime. The strategy's own decision
                        // is used when it gives one, so the record matches the cap it applied.
                        const tracked =
                            allocationLocation.tracked ??
                            (await this.stockLevelService.isInventoryTrackedAtLocation(
                                orderCtx,
                                productVariant,
                                allocationLocation.location.id,
                            ));
                        const allocation = new Allocation({
                            productVariant: new ProductVariant({ id: productVariant.id }),
                            stockLocation: allocationLocation.location,
                            quantity: allocationLocation.quantity,
                            orderLine,
                            tracked,
                        });
                        allocations.push(allocation);

                        if (tracked) {
                            await this.stockLevelService.updateStockAllocatedForLocation(
                                orderCtx,
                                productVariant.id,
                                allocationLocation.location.id,
                                allocationLocation.quantity,
                            );
                        }
                    }
                    if (!part.ownStock && allocatedForLine < quantity) {
                        // The units which fall short are recorded as untracked, so that the
                        // stock movements of the line keep the component quantities from which
                        // its later movements read its components. They change no figures.
                        allocations.push(
                            new Allocation({
                                productVariant: new ProductVariant({ id: productVariant.id }),
                                stockLocation:
                                    allocationLocations[0]?.location ??
                                    (await this.stockLocationService.defaultStockLocation(orderCtx)),
                                quantity: quantity - allocatedForLine,
                                orderLine,
                                tracked: false,
                            }),
                        );
                    }
                }
            }
            const savedAllocations = await this.connection.getRepository(txCtx, Allocation).save(allocations);
            // The allocation replaces the stock reservation of each line
            await this.stockReservationService.releaseOrderLineReservations(
                txCtx,
                orderLinesToAllocate.map(({ orderLine }) => orderLine.id),
            );
            if (savedAllocations.length) {
                await this.eventBus.publish(new StockMovementEvent(txCtx, savedAllocations));
            }
            for (const { order, shortfalls } of shortfallsByOrder.values()) {
                // Surface the shortfall in the logs: allocation is capped rather than failed (the
                // payment may already be captured), so without this a paid-but-under-allocated Order
                // looks normal in the admin UI. The StockShortfallEvent lets a plugin react further.
                for (const shortfall of shortfalls) {
                    Logger.warn(
                        `Stock shortfall on Order ${order.code}: ProductVariant ` +
                            `${shortfall.productVariantId} requested ${shortfall.requested}, ` +
                            `allocated ${shortfall.allocated}`,
                        loggerCtx,
                    );
                }
                await this.eventBus.publish(new StockShortfallEvent(txCtx, order, shortfalls));
            }
            return savedAllocations;
        });
    }

    /**
     * @description
     * Creates {@link Sale}s for each OrderLine in the Order. For ProductVariants
     * which are configured to track stock levels, the `ProductVariant.stockAllocated` value is
     * reduced and the `stockOnHand` value is also reduced by the OrderLine quantity, indicating
     * that the stock is no longer allocated, but is actually sold and no longer available.
     */
    async createSalesForOrder(ctx: RequestContext, lines: OrderLineInput[]): Promise<Sale[]> {
        const sales: Sale[] = [];
        const orderLines = await this.connection
            .getRepository(ctx, OrderLine)
            .find({ where: { id: In(lines.map(line => line.orderLineId)) }, relations: { order: true } });
        const orderContexts = new Map<string, RequestContext>();
        const ledgerCache = new Map<string, OrderLineStockLedger>();
        // Untracked variants are locked too: what these movements change follows the tracked
        // state recorded on earlier movements, which can differ from the current setting.
        await this.lockStockOfOrderLines(ctx, orderLines, orderContexts);
        for (const lineRow of lines) {
            const orderLine = orderLines.find(line => idsAreEqual(line.id, lineRow.orderLineId));
            if (!orderLine) {
                continue;
            }
            const orderCtx = await this.getOrderContext(ctx, orderLine.order.id, orderContexts);
            for (const part of await this.getStockParts(ctx, orderCtx, orderLine)) {
                const productVariant = part.variant;
                const saleLocations = await this.stockLocationService.getSaleLocations(
                    orderCtx,
                    part.orderLine,
                    lineRow.quantity * part.perUnit,
                );
                for (const saleLocation of saleLocations) {
                    const trackedQuantity = await this.getTrackedQuantity(
                        orderCtx,
                        orderLine.id,
                        productVariant,
                        saleLocation,
                        'allocated',
                        ledgerCache,
                    );
                    for (const [quantity, tracked] of this.splitByTracked(
                        saleLocation.quantity,
                        trackedQuantity,
                    )) {
                        sales.push(
                            new Sale({
                                productVariant,
                                quantity: -quantity,
                                orderLine,
                                stockLocation: saleLocation.location,
                                tracked,
                            }),
                        );
                    }
                    if (trackedQuantity > 0) {
                        await this.stockLevelService.updateStockAllocatedForLocation(
                            orderCtx,
                            productVariant.id,
                            saleLocation.location.id,
                            -trackedQuantity,
                        );
                        await this.stockLevelService.updateStockOnHandForLocation(
                            orderCtx,
                            productVariant.id,
                            saleLocation.location.id,
                            -trackedQuantity,
                        );
                    }
                }
            }
        }
        const savedSales = await this.connection.getRepository(ctx, Sale).save(sales);
        if (savedSales.length) {
            await this.eventBus.publish(new StockMovementEvent(ctx, savedSales));
        }
        return savedSales;
    }

    /**
     * @description
     * Creates a {@link Cancellation} for each of the specified OrderItems. For ProductVariants
     * which are configured to track stock levels, the `ProductVariant.stockOnHand` value is
     * increased for each Cancellation, allowing that stock to be sold again.
     */
    async createCancellationsForOrderLines(
        ctx: RequestContext,
        lineInputs: OrderLineInput[],
    ): Promise<Cancellation[]> {
        const orderLines = await this.connection.getRepository(ctx, OrderLine).find({
            where: {
                id: In(lineInputs.map(l => l.orderLineId)),
            },
            relations: { productVariant: true, order: true },
        });
        const orderContexts = new Map<string, RequestContext>();
        const ledgerCache = new Map<string, OrderLineStockLedger>();

        // Untracked variants are locked too: what these movements change follows the tracked
        // state recorded on earlier movements, which can differ from the current setting.
        await this.lockStockOfOrderLines(ctx, orderLines, orderContexts);

        const cancellations: Cancellation[] = [];
        for (const orderLine of orderLines) {
            const lineInput = lineInputs.find(l => idsAreEqual(l.orderLineId, orderLine.id));
            if (!lineInput) {
                continue;
            }
            const orderCtx = await this.getOrderContext(ctx, orderLine.order.id, orderContexts);
            for (const part of await this.getStockParts(ctx, orderCtx, orderLine)) {
                const cancellationLocations = await this.stockLocationService.getCancellationLocations(
                    orderCtx,
                    part.orderLine,
                    lineInput.quantity * part.perUnit,
                );
                for (const cancellationLocation of cancellationLocations) {
                    const trackedQuantity = await this.getTrackedQuantity(
                        orderCtx,
                        orderLine.id,
                        part.variant,
                        cancellationLocation,
                        'sold',
                        ledgerCache,
                    );
                    for (const [quantity, tracked] of this.splitByTracked(
                        cancellationLocation.quantity,
                        trackedQuantity,
                    )) {
                        cancellations.push(
                            new Cancellation({
                                productVariant: part.variant,
                                quantity,
                                orderLine,
                                stockLocation: cancellationLocation.location,
                                tracked,
                            }),
                        );
                    }
                    if (trackedQuantity > 0) {
                        await this.stockLevelService.updateStockOnHandForLocation(
                            orderCtx,
                            part.variant.id,
                            cancellationLocation.location.id,
                            trackedQuantity,
                        );
                    }
                }
            }
        }
        const savedCancellations = await this.connection.getRepository(ctx, Cancellation).save(cancellations);
        if (savedCancellations.length) {
            await this.eventBus.publish(new StockMovementEvent(ctx, savedCancellations));
        }
        return savedCancellations;
    }

    /**
     * @description
     * Creates a {@link Release} for each of the specified OrderItems. For ProductVariants
     * which are configured to track stock levels, the `ProductVariant.stockAllocated` value is
     * reduced, indicating that this stock is once again available to buy.
     */
    async createReleasesForOrderLines(ctx: RequestContext, lineInputs: OrderLineInput[]): Promise<Release[]> {
        const releases: Release[] = [];
        const orderLines = await this.connection.getRepository(ctx, OrderLine).find({
            where: { id: In(lineInputs.map(l => l.orderLineId)) },
            relations: { productVariant: true, order: true },
        });
        const orderContexts = new Map<string, RequestContext>();
        const ledgerCache = new Map<string, OrderLineStockLedger>();
        // Untracked variants are locked too: what these movements change follows the tracked
        // state recorded on earlier movements, which can differ from the current setting.
        await this.lockStockOfOrderLines(ctx, orderLines, orderContexts);
        for (const orderLine of orderLines) {
            const lineInput = lineInputs.find(l => idsAreEqual(l.orderLineId, orderLine.id));
            if (!lineInput) {
                continue;
            }
            const orderCtx = await this.getOrderContext(ctx, orderLine.order.id, orderContexts);
            for (const part of await this.getStockParts(ctx, orderCtx, orderLine)) {
                const releaseLocations = await this.stockLocationService.getReleaseLocations(
                    orderCtx,
                    part.orderLine,
                    lineInput.quantity * part.perUnit,
                );
                for (const releaseLocation of releaseLocations) {
                    const trackedQuantity = await this.getTrackedQuantity(
                        orderCtx,
                        orderLine.id,
                        part.variant,
                        releaseLocation,
                        'allocated',
                        ledgerCache,
                    );
                    for (const [quantity, tracked] of this.splitByTracked(
                        releaseLocation.quantity,
                        trackedQuantity,
                    )) {
                        releases.push(
                            new Release({
                                productVariant: part.variant,
                                quantity,
                                orderLine,
                                stockLocation: releaseLocation.location,
                                tracked,
                            }),
                        );
                    }
                    if (trackedQuantity > 0) {
                        await this.stockLevelService.updateStockAllocatedForLocation(
                            orderCtx,
                            part.variant.id,
                            releaseLocation.location.id,
                            -trackedQuantity,
                        );
                    }
                }
            }
        }
        const savedReleases = await this.connection.getRepository(ctx, Release).save(releases);
        if (savedReleases.length) {
            await this.eventBus.publish(new StockMovementEvent(ctx, savedReleases));
        }
        return savedReleases;
    }

    /**
     * @description
     * Reverses Sales when a Fulfillment is cancelled: the units go back on hand and are allocated
     * to the OrderLine again, so that it can be fulfilled again. For each StockLocation, a
     * {@link Cancellation} and an {@link Allocation} are created with the same `tracked` state as
     * the Sales they reverse. Only units whose Sale deducted stockOnHand change the figures, so
     * the stock figures come out exactly as they were before the Fulfillment, whatever
     * `trackInventory` is now.
     *
     * Before v4.0, the default FulfillmentProcess called `createCancellationsForOrderLines()`
     * then `createAllocationsForOrderLines()`, which re-resolved tracking and re-ran the
     * StockLocationStrategy (capping the re-allocation by available stock).
     *
     * @since 4.0.0
     */
    async reverseSalesForOrderLines(
        ctx: RequestContext,
        lineInputs: OrderLineInput[],
    ): Promise<{ cancellations: Cancellation[]; allocations: Allocation[] }> {
        return this.connection.withTransaction(ctx, async txCtx => {
            const orderLines = await this.connection.getRepository(txCtx, OrderLine).find({
                where: { id: In(lineInputs.map(l => l.orderLineId)) },
                relations: { productVariant: true, order: true },
            });
            const orderContexts = new Map<string, RequestContext>();
            await this.lockStockOfOrderLines(ctx, orderLines, orderContexts, txCtx);
            const ledgerCache = new Map<string, OrderLineStockLedger>();
            const cancellations: Cancellation[] = [];
            const allocations: Allocation[] = [];
            for (const orderLine of orderLines) {
                const lineInput = lineInputs.find(l => idsAreEqual(l.orderLineId, orderLine.id));
                if (!lineInput) {
                    continue;
                }
                const orderCtx = await this.getOrderContext(txCtx, orderLine.order.id, orderContexts);
                for (const part of await this.getStockParts(ctx, orderCtx, orderLine)) {
                    const locations = await this.stockLocationService.getCancellationLocations(
                        orderCtx,
                        part.orderLine,
                        lineInput.quantity * part.perUnit,
                    );
                    for (const entry of locations) {
                        const { location, quantity: locationQuantity } = entry;
                        const trackedQuantity = await this.getTrackedQuantity(
                            orderCtx,
                            orderLine.id,
                            part.variant,
                            entry,
                            'sold',
                            ledgerCache,
                        );
                        for (const [quantity, tracked] of this.splitByTracked(
                            locationQuantity,
                            trackedQuantity,
                        )) {
                            cancellations.push(
                                new Cancellation({
                                    productVariant: part.variant,
                                    quantity,
                                    orderLine,
                                    stockLocation: location,
                                    tracked,
                                }),
                            );
                            allocations.push(
                                new Allocation({
                                    productVariant: new ProductVariant({ id: part.variant.id }),
                                    quantity,
                                    orderLine,
                                    stockLocation: location,
                                    tracked,
                                }),
                            );
                        }
                        if (trackedQuantity > 0) {
                            await this.stockLevelService.updateStockOnHandForLocation(
                                orderCtx,
                                part.variant.id,
                                location.id,
                                trackedQuantity,
                            );
                            await this.stockLevelService.updateStockAllocatedForLocation(
                                orderCtx,
                                part.variant.id,
                                location.id,
                                trackedQuantity,
                            );
                        }
                    }
                }
            }
            const savedCancellations = await this.connection
                .getRepository(txCtx, Cancellation)
                .save(cancellations);
            const savedAllocations = await this.connection.getRepository(txCtx, Allocation).save(allocations);
            if (savedCancellations.length) {
                await this.eventBus.publish(new StockMovementEvent(txCtx, savedCancellations));
            }
            if (savedAllocations.length) {
                await this.eventBus.publish(new StockMovementEvent(txCtx, savedAllocations));
            }
            return { cancellations: savedCancellations, allocations: savedAllocations };
        });
    }

    /**
     * The components whose stock the OrderLine uses. They are read once per request, before the
     * first stock movement of the request is written: the cancel flows write their movements
     * before they lower the line quantity, and the components are read from both.
     *
     * @param ctx The RequestContext of the request, which keys the cache
     * @param orderCtx The RequestContext of the Order, which reads them
     */
    private getLineComponents(
        ctx: RequestContext,
        orderCtx: RequestContext,
        orderLine: OrderLine,
    ): Promise<StockComponent[]> {
        return this.requestCache.get(ctx, `StockMovementService.lineComponents:${String(orderLine.id)}`, () =>
            this.stockLevelService.getStockComponentsOfOrderLine(orderCtx, orderLine),
        );
    }

    /**
     * The stock of each component of the OrderLine. A line which uses the stock of its own
     * ProductVariant has one part, with the line itself.
     */
    private async getStockParts(
        ctx: RequestContext,
        orderCtx: RequestContext,
        orderLine: OrderLine,
    ): Promise<StockPart[]> {
        const components = await this.getLineComponents(ctx, orderCtx, orderLine);
        const parts: StockPart[] = [];
        for (const component of components) {
            const ownStock =
                components.length === 1 &&
                idsAreEqual(component.productVariantId, orderLine.productVariantId) &&
                component.quantity === 1;
            const variant =
                (ownStock ? orderLine.productVariant : undefined) ??
                (await this.connection.getEntityOrThrow(
                    orderCtx,
                    ProductVariant,
                    component.productVariantId,
                    { includeSoftDeleted: true },
                ));
            let componentLine = orderLine;
            if (!ownStock) {
                // The StockLocationStrategy sees the line as a line of the component
                componentLine = new OrderLine(orderLine);
                componentLine.productVariant = variant;
                componentLine.productVariantId = variant.id;
                componentLine.quantity = orderLine.quantity * component.quantity;
            }
            parts.push({ variant, perUnit: component.quantity, ownStock, orderLine: componentLine });
        }
        return parts;
    }

    /**
     * Locks the StockLevels of the components of the OrderLines, tracked or not, in one call.
     */
    private async lockStockOfOrderLines(
        ctx: RequestContext,
        orderLines: OrderLine[],
        orderContexts: Map<string, RequestContext>,
        txCtx = ctx,
    ): Promise<void> {
        const ids: ID[] = [];
        for (const orderLine of orderLines) {
            const orderCtx = await this.getOrderContext(txCtx, orderLine.order.id, orderContexts);
            const components = await this.getLineComponents(ctx, orderCtx, orderLine);
            ids.push(...components.map(c => c.productVariantId));
        }
        await this.stockLevelService.lockStockLevelsForVariants(txCtx, ids, {
            includeUntrackedVariants: true,
        });
    }

    private async getOrderContext(
        ctx: RequestContext,
        orderId: ID,
        cache: Map<string, RequestContext>,
    ): Promise<RequestContext> {
        const key = String(orderId);
        let orderCtx = cache.get(key);
        if (!orderCtx) {
            orderCtx = await this.requestContextService.forOrder(ctx, orderId);
            cache.set(key, orderCtx);
        }
        return orderCtx;
    }

    /**
     * How much of a release, sale or cancellation at one location is tracked inventory, i.e.
     * changes the StockLevel figures. The StockLocationStrategy's base implementation says so on
     * each part it returns (from the {@link OrderLineStockLedger}). A strategy which overrides
     * `forRelease`, `forSale` or `forCancellation` without setting `tracked` is covered by
     * reading the same ledger here.
     */
    private async getTrackedQuantity(
        ctx: RequestContext,
        orderLineId: ID,
        productVariant: Pick<ProductVariant, 'id' | 'trackInventory'>,
        part: LocationWithQuantity,
        mode: 'allocated' | 'sold',
        cache: Map<string, OrderLineStockLedger>,
    ): Promise<number> {
        if (part.tracked !== undefined) {
            return part.tracked ? part.quantity : 0;
        }
        const key = `${String(orderLineId)}:${String(productVariant.id)}`;
        let ledger = cache.get(key);
        if (!ledger) {
            ledger = await OrderLineStockLedger.load(ctx, this.connection, orderLineId, productVariant.id);
            cache.set(key, ledger);
        }
        const legacyTracked = ledger.hasLegacyRows(part.location.id)
            ? await this.stockLevelService.isInventoryTrackedAtLocation(ctx, productVariant, part.location.id)
            : false;
        return Math.min(part.quantity, ledger.outstanding(part.location.id, mode, legacyTracked).tracked);
    }

    /**
     * Splits a movement quantity into its tracked and untracked parts, omitting an empty part.
     */
    private splitByTracked(total: number, trackedQuantity: number): Array<[number, boolean]> {
        const parts: Array<[number, boolean]> = [];
        if (trackedQuantity > 0) {
            parts.push([trackedQuantity, true]);
        }
        if (total - trackedQuantity > 0) {
            parts.push([total - trackedQuantity, false]);
        }
        return parts;
    }
}
