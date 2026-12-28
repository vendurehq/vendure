import { RequestContext } from '../../../api/common/request-context';
import { Injector } from '../../../common/injector';
import { idsAreEqual } from '../../../common/utils';
import {
    StoreReadinessCheck,
    StoreReadinessCheckInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
} from '../../../config/store-readiness/store-readiness-check';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { StockLocationService } from '../../services/stock-location.service';
import { isInStockLocationList } from '../utils/stock-location-list';

import { finding, fix } from './store-readiness-types';

/** The Store has a stock location assigned. */
export class StockLocationsCheck implements StoreReadinessCheck {
    readonly name = 'stock-locations';
    private stockLocationService: StockLocationService;

    init(injector: Injector) {
        this.stockLocationService = injector.get(StockLocationService);
    }

    async check(ctx: RequestContext, { store }: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
        if (!store) {
            return [];
        }
        const { totalItems } = await this.stockLocationService.findAll(ctx, { take: 1 });
        if (totalItems > 0) {
            return [];
        }
        return [
            finding(ctx, {
                code: 'store.no-stock-location',
                severity: StoreReadinessSeverity.ERROR,
                messageKey: 'no-stock-location',
                variables: { store: store.code },
                storeId: store.id,
                fixes: [
                    fix(
                        ctx,
                        'stock-location.create',
                        { name: 'Default stock location' },
                        'fix-create-stock-location',
                    ),
                ],
            }),
        ];
    }
}

/**
 * Each Market which narrows the stock locations still has one of the Store's. A Store with no
 * stock location at all is reported by {@link StockLocationsCheck}.
 */
export class MarketStockLocationsCheck implements StoreReadinessCheck {
    readonly name = 'market-stock-locations';
    private stockLocationService: StockLocationService;

    init(injector: Injector) {
        this.stockLocationService = injector.get(StockLocationService);
    }

    async check(ctx: RequestContext, input: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
        if (!input.store) {
            return [];
        }
        const { store, markets } = input;
        const narrowed = markets.filter(market => market.stockLocations.length > 0);
        if (narrowed.length === 0) {
            return [];
        }
        const storeLocationIds = await this.stockLocationService.getStoreStockLocationIds(ctx, store.id);
        if (storeLocationIds.length === 0) {
            return [];
        }
        return narrowed
            .filter(
                market =>
                    !market.stockLocations.some(location =>
                        storeLocationIds.some(id => idsAreEqual(id, location.id)),
                    ),
            )
            .map(market =>
                finding(ctx, {
                    code: 'store.market.no-stock-location',
                    severity: StoreReadinessSeverity.ERROR,
                    messageKey: 'market-no-stock-location',
                    variables: { store: store.code, market: market.code },
                    storeId: store.id,
                    entityType: 'Market',
                    entityId: market.id,
                }),
            );
    }
}

/**
 * Each SalesChannel which narrows the stock locations still has one of the Store's for each Market
 * it allows, within that Market's own list. A Market which has none on its own is reported by
 * {@link MarketStockLocationsCheck}.
 */
export class SalesChannelStockLocationsCheck implements StoreReadinessCheck {
    readonly name = 'sales-channel-stock-locations';
    private connection: TransactionalConnection;
    private stockLocationService: StockLocationService;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        this.stockLocationService = injector.get(StockLocationService);
    }

    async check(ctx: RequestContext, input: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
        if (!input.store) {
            return [];
        }
        const { store, markets } = input;
        const storeId = store.id;
        const salesChannels = await this.connection.getRepository(ctx, SalesChannel).find({
            where: { storeId },
            relations: { stockLocations: true, allowedMarkets: true },
            order: { code: 'ASC' },
        });
        const narrowed = salesChannels.filter(salesChannel => salesChannel.stockLocations.length > 0);
        if (narrowed.length === 0) {
            return [];
        }
        const storeLocationIds = await this.stockLocationService.getStoreStockLocationIds(ctx, storeId);
        if (storeLocationIds.length === 0) {
            return [];
        }
        const findings: StoreReadinessFinding[] = [];
        for (const salesChannel of narrowed) {
            const allowed = salesChannel.allowedMarkets.length
                ? markets.filter(market =>
                      salesChannel.allowedMarkets.some(m => idsAreEqual(m.id, market.id)),
                  )
                : markets;
            for (const market of allowed) {
                const marketIds = storeLocationIds.filter(id =>
                    isInStockLocationList(market.stockLocations, id),
                );
                if (
                    marketIds.length &&
                    !marketIds.some(id => isInStockLocationList(salesChannel.stockLocations, id))
                ) {
                    findings.push(
                        finding(ctx, {
                            code: 'store.sales-channel.no-stock-location',
                            severity: StoreReadinessSeverity.ERROR,
                            messageKey: 'sales-channel-no-stock-location',
                            variables: {
                                store: store.code,
                                salesChannel: salesChannel.code,
                                market: market.code,
                            },
                            storeId: store.id,
                            entityType: 'SalesChannel',
                            entityId: salesChannel.id,
                        }),
                    );
                }
            }
        }
        return findings;
    }
}
