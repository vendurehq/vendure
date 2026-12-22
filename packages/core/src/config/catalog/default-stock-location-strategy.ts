import type { OrderLine } from '../../entity/order-line/order-line.entity';
import type { GlobalSettingsService, StockLevelService } from '../../service/index';

import { GlobalFlag } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { InternalServerError, UserInputError } from '../../common/error/errors';
import { Injector } from '../../common/injector';
import { idsAreEqual } from '../../common/utils';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { FulfillmentLine } from '../../entity/order-line-reference/fulfillment-line.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { StockLevel } from '../../entity/stock-level/stock-level.entity';
import { StockLocation } from '../../entity/stock-location/stock-location.entity';
import { Allocation } from '../../entity/stock-movement/allocation.entity';
import { Release } from '../../entity/stock-movement/release.entity';
import { Sale } from '../../entity/stock-movement/sale.entity';

import { AvailableStock, LocationWithQuantity, StockLocationStrategy } from './stock-location-strategy';

export abstract class BaseStockLocationStrategy implements StockLocationStrategy {
    protected connection: TransactionalConnection;
    /** @internal */
    protected injector: Injector;
    /** @internal */
    protected globalSettingsService: GlobalSettingsService;
    /** @internal */
    protected stockLevelService: StockLevelService;

    init(injector: Injector): void | Promise<void> {
        this.injector = injector;
        this.connection = injector.get(TransactionalConnection);
    }

    abstract getAvailableStock(
        ctx: RequestContext,
        productVariantId: ID,
        stockLevels: StockLevel[],
    ): AvailableStock | Promise<AvailableStock>;

    abstract forAllocation(
        ctx: RequestContext,
        stockLocations: StockLocation[],
        orderLine: OrderLine,
        quantity: number,
    ): LocationWithQuantity[] | Promise<LocationWithQuantity[]>;

    async forCancellation(
        ctx: RequestContext,
        stockLocations: StockLocation[],
        orderLine: OrderLine,
        quantity: number,
        fulfillmentId?: ID,
    ): Promise<LocationWithQuantity[]> {
        if (fulfillmentId != null) {
            return this.getFulfillmentLocations(ctx, stockLocations, orderLine, quantity, fulfillmentId);
        }
        return this.getLocationsBasedOnAllocations(ctx, stockLocations, orderLine, quantity);
    }

    private async getFulfillmentLocations(
        ctx: RequestContext,
        stockLocations: StockLocation[],
        orderLine: OrderLine,
        quantity: number,
        fulfillmentId: ID,
    ): Promise<LocationWithQuantity[]> {
        // Sales reference the order line, not the fulfillment. Match each fulfillment's
        // units to its batch of sales in creation order, including previously cancelled
        // fulfillments: cancellation adds movements but does not remove the original sales.
        const order = { createdAt: 'ASC', id: 'ASC' } as const;
        const lines = await this.connection.getRepository(ctx, FulfillmentLine).find({
            where: { orderLineId: orderLine.id },
            order,
        });
        const sales = await this.connection.getRepository(ctx, Sale).find({
            where: { orderLine: { id: orderLine.id } },
            order,
        });
        if (!sales.length) {
            // An untracked variant may have no stock movements.
            return [];
        }
        const inconsistent = () =>
            new UserInputError('error.inconsistent-stock-movements', { orderLineId: orderLine.id });
        // Unlike incrementing ids, UUIDs cannot break a timestamp tie between
        // fulfillments. Never guess when it could change the warehouse restocked.
        const needsDistinctTimes =
            typeof sales[0].id === 'string' &&
            sales.some(s => s.stockLocationId !== sales[0].stockLocationId);
        // A fulfillment can repeat an order line. Sales are grouped once per line.
        const quantities = new Map<ID, number>();
        for (const [i, line] of lines.entries()) {
            const previous = lines[i - 1];
            if (
                needsDistinctTimes &&
                previous &&
                line.fulfillmentId !== previous.fulfillmentId &&
                line.createdAt.getTime() === previous.createdAt.getTime()
            ) {
                throw inconsistent();
            }
            quantities.set(line.fulfillmentId, (quantities.get(line.fulfillmentId) ?? 0) + line.quantity);
        }
        const result: LocationWithQuantity[] = [];
        let index = 0;
        for (const [id, units] of quantities) {
            if (
                needsDistinctTimes &&
                index > 0 &&
                sales[index]?.createdAt.getTime() === sales[index - 1].createdAt.getTime()
            ) {
                throw inconsistent();
            }
            let remaining = units;
            while (remaining > 0) {
                const sale = sales[index++];
                if (!sale || sale.quantity >= 0 || -sale.quantity > remaining) {
                    throw inconsistent();
                }
                if (idsAreEqual(id, fulfillmentId)) {
                    const location = stockLocations.find(l => idsAreEqual(l.id, sale.stockLocationId));
                    if (!location) {
                        throw inconsistent();
                    }
                    result.push({ location, quantity: -sale.quantity });
                }
                remaining += sale.quantity;
            }
        }
        if (index !== sales.length || result.reduce((sum, l) => sum + l.quantity, 0) !== quantity) {
            throw inconsistent();
        }
        return result;
    }

    async forRelease(
        ctx: RequestContext,
        stockLocations: StockLocation[],
        orderLine: OrderLine,
        quantity: number,
    ): Promise<LocationWithQuantity[]> {
        return this.getLocationsBasedOnAllocations(ctx, stockLocations, orderLine, quantity, true);
    }

    async forSale(
        ctx: RequestContext,
        stockLocations: StockLocation[],
        orderLine: OrderLine,
        quantity: number,
    ): Promise<LocationWithQuantity[]> {
        return this.getLocationsBasedOnAllocations(ctx, stockLocations, orderLine, quantity, true);
    }

    /**
     * GlobalSettingsService and StockLevelService are resolved on first use rather than in
     * `init()`. Both have to be imported dynamically to break a circular dependency, and that is
     * asynchronous, while `init()` has to stay synchronous: it is a documented extension point,
     * so a subclass may override it with a synchronous method, and may call `super.init()`
     * without awaiting it. Resolving here means neither leaves a service unset.
     */
    protected async getGlobalSettingsService(): Promise<GlobalSettingsService> {
        if (!this.globalSettingsService) {
            const GlobalSettingsService = (await import('../../service/services/global-settings.service.js'))
                .GlobalSettingsService;
            this.globalSettingsService = this.getInjector().get(GlobalSettingsService);
        }
        return this.globalSettingsService;
    }

    /**
     * See {@link BaseStockLocationStrategy.getGlobalSettingsService} for why this is resolved
     * lazily.
     */
    protected async getStockLevelService(): Promise<StockLevelService> {
        if (!this.stockLevelService) {
            const StockLevelService = (await import('../../service/services/stock-level.service.js'))
                .StockLevelService;
            this.stockLevelService = this.getInjector().get(StockLevelService);
        }
        return this.stockLevelService;
    }

    /**
     * A subclass which overrides `init()` must call `super.init(injector)`, as it already had to
     * for `this.connection`. Saying so beats the TypeError that reaching into an unset Injector
     * would otherwise raise.
     */
    private getInjector(): Injector {
        if (!this.injector) {
            throw new InternalServerError(
                `${this.constructor.name} has no Injector: a StockLocationStrategy which overrides ` +
                    'init() must call super.init(injector).',
            );
        }
        return this.injector;
    }

    /**
     * Resolves the two ProductVariant settings which decide how much of it may be allocated:
     * whether its inventory is tracked at all, and the threshold below which its stock may not
     * fall. Both can defer to the global settings, so both are resolved here rather than read
     * from the ProductVariant directly.
     */
    protected async getVariantStockSettings(
        ctx: RequestContext,
        variant: ProductVariant,
    ): Promise<{ inventoryNotTracked: boolean; effectiveOutOfStockThreshold: number }> {
        const globalSettingsService = await this.getGlobalSettingsService();
        const { outOfStockThreshold, trackInventory } = await globalSettingsService.getSettings(ctx);

        const inventoryNotTracked =
            variant.trackInventory === GlobalFlag.FALSE ||
            (variant.trackInventory === GlobalFlag.INHERIT && trackInventory === false);
        const effectiveOutOfStockThreshold = variant.useGlobalOutOfStockThreshold
            ? outOfStockThreshold
            : variant.outOfStockThreshold;

        return {
            inventoryNotTracked,
            effectiveOutOfStockThreshold,
        };
    }

    private async getLocationsBasedOnAllocations(
        ctx: RequestContext,
        stockLocations: StockLocation[],
        orderLine: OrderLine,
        quantity: number,
        excludeConsumed = false,
    ) {
        const allocations = await this.connection.getRepository(ctx, Allocation).find({
            where: {
                orderLine: { id: orderLine.id },
            },
        });
        const consumedByLocationId = excludeConsumed
            ? await this.getConsumedQuantityByLocationId(ctx, orderLine)
            : new Map<ID, number>();
        let unallocated = quantity;
        const quantityByLocationId = new Map<ID, number>();
        for (const allocation of allocations) {
            const consumed = consumedByLocationId.get(allocation.stockLocationId) ?? 0;
            const used = Math.min(allocation.quantity, consumed);
            consumedByLocationId.set(allocation.stockLocationId, consumed - used);
            const qtyToAdd = Math.min(allocation.quantity - used, unallocated);
            if (qtyToAdd <= 0) {
                continue;
            }
            const qtyAtLocation = quantityByLocationId.get(allocation.stockLocationId);
            if (qtyAtLocation != null) {
                quantityByLocationId.set(allocation.stockLocationId, qtyAtLocation + qtyToAdd);
            } else {
                quantityByLocationId.set(allocation.stockLocationId, qtyToAdd);
            }
            unallocated -= qtyToAdd;
        }
        // Older split sales recorded the full quantity at every location. If any
        // consumption cannot be matched, choosing another location would hide the discrepancy.
        if ([...consumedByLocationId.values()].some(remaining => remaining > 0)) {
            throw new UserInputError('error.inconsistent-stock-movements', { orderLineId: orderLine.id });
        }
        return [...quantityByLocationId.entries()].map(([locationId, qty]) => ({
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            location: stockLocations.find(l => idsAreEqual(l.id, locationId))!,
            quantity: qty,
        }));
    }

    private async getConsumedQuantityByLocationId(ctx: RequestContext, orderLine: OrderLine) {
        const where = { orderLine: { id: orderLine.id } };
        const releases = await this.connection.getRepository(ctx, Release).find({ where });
        const sales = await this.connection.getRepository(ctx, Sale).find({ where });
        // Releases are positive and sales are negative. Both consume allocated stock.
        // Cancelling a fulfillment creates a new allocation, so do not undo the sale here.
        const consumed = new Map<ID, number>();
        for (const { stockLocationId, quantity } of releases) {
            consumed.set(stockLocationId, (consumed.get(stockLocationId) ?? 0) + quantity);
        }
        for (const { stockLocationId, quantity } of sales) {
            consumed.set(stockLocationId, (consumed.get(stockLocationId) ?? 0) - quantity);
        }
        return consumed;
    }
}

/**
 * @description
 * The DefaultStockLocationStrategy was the default implementation of the {@link StockLocationStrategy}
 * prior to the introduction of the {@link MultiChannelStockLocationStrategy}.
 * It assumes only a single StockLocation and that all stock is allocated from that location. When
 * more than one StockLocation or Channel is used, it will not behave as expected.
 *
 * Since 3.7.4, `forAllocation()` caps each allocation at the stock the ProductVariant actually has
 * available, read under a write lock. With the default {@link DefaultStockAllocationStrategy} the
 * saleable stock check runs on the transition to `ArrangingPayment` and the allocation runs on the
 * transition to `PaymentSettled`, in a later request, so another Order can take the stock in
 * between. Before 3.7.4 the allocation went through at the full quantity and oversold the variant.
 * Now the Order which loses that race is allocated less than it ordered, and
 * {@link StockShortfallEvent} reports the shortfall. The customer has already paid at that point,
 * and core neither refunds nor cancels the Order: subscribe to the event to decide what to do.
 *
 * @docsCategory products & stock
 * @since 2.0.0
 */
export class DefaultStockLocationStrategy extends BaseStockLocationStrategy {
    getAvailableStock(ctx: RequestContext, productVariantId: ID, stockLevels: StockLevel[]): AvailableStock {
        let stockOnHand = 0;
        let stockAllocated = 0;
        for (const stockLevel of stockLevels) {
            stockOnHand += stockLevel.stockOnHand;
            stockAllocated += stockLevel.stockAllocated;
        }
        return { stockOnHand, stockAllocated };
    }

    /**
     * @description
     * Allocates from the first StockLocation, capped at the quantity the ProductVariant still has
     * available: `stockOnHand - stockAllocated - outOfStockThreshold`, summed over every
     * StockLevel of the variant, which is the same figure the saleable stock check uses. The
     * StockLevels are read under a write lock, so a concurrent allocation of the same variant
     * waits and then sees this one's result.
     *
     * @since 3.7.4 - The quantity is capped and the StockLevels are read under a lock
     */
    async forAllocation(
        ctx: RequestContext,
        stockLocations: StockLocation[],
        orderLine: OrderLine,
        quantity: number,
    ): Promise<LocationWithQuantity[]> {
        const variant = await this.connection.getEntityOrThrow(
            ctx,
            ProductVariant,
            orderLine.productVariantId,
            { loadEagerRelations: false },
        );
        const { inventoryNotTracked, effectiveOutOfStockThreshold } = await this.getVariantStockSettings(
            ctx,
            variant,
        );
        if (inventoryNotTracked) {
            // Nothing is counted for an untracked variant, so there is nothing to cap it against
            // and no reason to make concurrent checkouts of it wait for each other.
            return [{ location: stockLocations[0], quantity }];
        }
        const stockLevelService = await this.getStockLevelService();
        const stockLevels = await stockLevelService.getLockedStockLevelsForVariant(
            ctx,
            orderLine.productVariantId,
        );
        const { stockOnHand, stockAllocated } = this.getAvailableStock(
            ctx,
            orderLine.productVariantId,
            stockLevels,
        );
        // A negative threshold is a permitted backorder depth, so this stays above
        // `stockOnHand` by exactly that much. A variant with no StockLevel row counts as zero of
        // both figures, which is what the saleable stock check makes of it too.
        const quantityAvailable = stockOnHand - stockAllocated - effectiveOutOfStockThreshold;
        const quantityToAllocate = Math.min(quantity, quantityAvailable);
        if (quantityToAllocate <= 0) {
            return [];
        }
        return [{ location: stockLocations[0], quantity: quantityToAllocate }];
    }
}
