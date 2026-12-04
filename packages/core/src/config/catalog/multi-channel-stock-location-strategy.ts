import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { OrderLine } from '../../entity/order-line/order-line.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { StockLevel } from '../../entity/stock-level/stock-level.entity';
import { StockLocation } from '../../entity/stock-location/stock-location.entity';

import { BaseStockLocationStrategy } from './default-stock-location-strategy';
import { AvailableStock, LocationWithQuantity, StockLocationStrategy } from './stock-location-strategy';

/**
 * @description
 * The MultiChannelStockLocationStrategy is the default {@link StockLocationStrategy}. It allocates
 * across the StockLocations it is given, in turn. Vendure passes it only the locations which serve
 * the request: those which the Store owns or is assigned to, narrowed by the lists of the Market
 * and the SalesChannel.
 *
 * @docsCategory products & stock
 * @since 3.1.0
 */
export class MultiChannelStockLocationStrategy extends BaseStockLocationStrategy {
    /** @internal */
    async getAvailableStock(
        ctx: RequestContext,
        productVariantId: ID,
        stockLevels: StockLevel[],
        productVariant?: Pick<ProductVariant, 'id' | 'trackInventory'>,
    ): Promise<AvailableStock> {
        const variant = productVariant ?? (await this.getVariant(ctx, productVariantId));
        return this.sumStockLevels(ctx, variant, stockLevels);
    }

    /**
     * @description
     * Allocates from the active Channel's StockLocations, in their order: first from tracked
     * StockLevels, each giving at most `stockOnHand - stockAllocated - outOfStockThreshold`, then
     * whatever is still needed from the first untracked StockLevel. Tracked StockLevels are read
     * under a write lock, so concurrent allocations of the same variant cannot both take the same
     * units.
     *
     * @since 4.0.0 - Tracking is resolved per StockLevel; tracked stock is used before untracked
     */
    async forAllocation(
        ctx: RequestContext,
        stockLocations: StockLocation[],
        orderLine: OrderLine,
        quantity: number,
    ): Promise<LocationWithQuantity[]> {
        const variant = await this.getVariant(ctx, orderLine.productVariantId);
        const { effectiveOutOfStockThreshold } = await this.getVariantStockSettings(ctx, variant);
        const levels = await this.getStockLevelsForAllocation(ctx, variant);
        const inScope = this.orderLevelsByLocation(levels, stockLocations);
        const locations: LocationWithQuantity[] = [];
        let remaining = quantity;
        for (const { level, location } of inScope.filter(e => e.tracked)) {
            if (remaining <= 0) {
                break;
            }
            const quantityAvailable = level.stockOnHand - level.stockAllocated - effectiveOutOfStockThreshold;
            const take = Math.min(remaining, quantityAvailable);
            if (take > 0) {
                locations.push({ location, quantity: take, tracked: true });
                remaining -= take;
            }
        }
        const untracked = inScope.find(e => !e.tracked);
        if (remaining > 0 && untracked) {
            locations.push({ location: untracked.location, quantity: remaining, tracked: false });
        }
        return locations;
    }
}
