import { Injectable } from '@nestjs/common';

import { TransactionalConnection } from '../../connection/transactional-connection';
import { ApiKey } from '../../entity/api-key/api-key.entity';
import { Channel } from '../../entity/channel/channel.entity';
import { CustomerGroup } from '../../entity/customer-group/customer-group.entity';
import { Listing } from '../../entity/listing/listing.entity';
import { Market } from '../../entity/market/market.entity';
import { PriceList } from '../../entity/price-list/price-list.entity';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { StockLocation } from '../../entity/stock-location/stock-location.entity';
import { Store } from '../../entity/store/store.entity';
import { TelemetryConfig, TelemetryFeatures } from '../telemetry.types';

/**
 * Collects feature adoption flags for telemetry.
 * DB-dependent flags are resolved in parallel. Each flag is derived
 * independently so a single failure does not affect the others.
 *
 * Config-derived flags (`customFieldsInUse`, `scheduledTasks`) are read
 * from the already-collected `TelemetryConfig` to avoid duplicating
 * iteration logic that lives in `ConfigCollector`.
 */
@Injectable()
export class FeaturesCollector {
    constructor(private readonly connection: TransactionalConnection) {}

    async collect(config: TelemetryConfig, currencyCount?: number): Promise<TelemetryFeatures> {
        const rawConnection = this.connection.rawConnection;
        const dbReady = rawConnection?.isInitialized;

        // Run all DB queries in parallel — they are independent
        const [
            multiChannel,
            sellerCount,
            multiStockLocation,
            apiKeysEnabled,
            multiStore,
            multiMarket,
            multiSalesChannel,
            priceListsInUse,
            sellerListingsInUse,
            customerGroupsInUse,
        ] = await Promise.all([
            this.safeCount(dbReady, Channel, count => count > 1),
            this.safeCount(dbReady, Seller, count => count),
            this.safeCount(dbReady, StockLocation, count => count > 1),
            this.safeCount(dbReady, ApiKey, count => count > 0),
            this.safeCount(dbReady, Store, count => count > 1),
            this.safeCount(dbReady, Market, count => count > 1),
            this.safeCount(dbReady, SalesChannel, count => count > 1),
            this.safeCount(dbReady, PriceList, count => count > 0),
            this.safeCount(dbReady, Listing, count => count > 0),
            this.safeCount(dbReady, CustomerGroup, count => count > 0),
        ]);

        const features: TelemetryFeatures = {
            multiChannel,
            multiVendor: this.deriveMultiVendor(sellerCount, sellerListingsInUse, dbReady, config),
            multiStockLocation,
            apiKeysEnabled,
            // Derived from already-collected config — no duplicate iteration
            customFieldsInUse: (config.customFieldsCount ?? 0) > 0,
            scheduledTasks: (config.scheduledTaskCount ?? 0) > 0,
            // Derived from the already-collected i18n currency count — no duplicate query
            multiCurrency: currencyCount === undefined ? undefined : currencyCount > 1,
        };

        if (multiStore !== undefined) features.multiStore = multiStore;
        if (multiMarket !== undefined) features.multiMarket = multiMarket;
        if (multiSalesChannel !== undefined) features.multiSalesChannel = multiSalesChannel;
        if (priceListsInUse !== undefined) features.priceListsInUse = priceListsInUse;
        if (sellerListingsInUse !== undefined) features.sellerListingsInUse = sellerListingsInUse;
        if (priceListsInUse !== undefined || customerGroupsInUse !== undefined) {
            features.b2bSignals = Boolean(priceListsInUse || customerGroupsInUse);
        }
        if (config.stockReservationStrategy && config.stockReservationStrategy !== 'unknown') {
            features.stockReservationsEnabled =
                config.stockReservationStrategy !== 'NoStockReservationStrategy';
        }

        return features;
    }

    /**
     * Derives multiVendor from seller count, v4 seller listings, and strategy name.
     * When DB is unavailable, returns `undefined` to stay consistent
     * with other DB-dependent flags — the strategy check alone is
     * not authoritative enough to report a definitive value.
     */
    private deriveMultiVendor(
        sellerCount: number | undefined,
        sellerListingsInUse: boolean | undefined,
        dbReady: boolean | undefined,
        config: TelemetryConfig,
    ): boolean | undefined {
        try {
            if (!dbReady) return undefined;
            const multipleSellers = sellerCount !== undefined && sellerCount > 1;
            const strategyName = config.orderSellerStrategy ?? 'unknown';
            const customStrategy =
                strategyName !== 'DefaultOrderSellerStrategy' && strategyName !== 'unknown';
            return multipleSellers || Boolean(sellerListingsInUse) || customStrategy;
        } catch {
            return undefined;
        }
    }

    private async safeCount<T>(
        dbReady: boolean | undefined,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
        entity: Function,
        map: (count: number) => T,
    ): Promise<T | undefined> {
        try {
            if (!dbReady) return undefined;
            const count = await this.connection.rawConnection.getRepository(entity).count();
            return map(count);
        } catch {
            return undefined;
        }
    }
}
