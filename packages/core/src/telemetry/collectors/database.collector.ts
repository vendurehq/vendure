import { Injectable } from '@nestjs/common';
import { CurrencyCode, OrderType } from '@vendure/common/lib/generated-types';
import fs from 'node:fs';
import { IsNull, MoreThanOrEqual, Not, type Repository } from 'typeorm';

import { ConfigService } from '../../config/config.service';
import { getDatabaseType as getConfiguredDatabaseType } from '../../connection/database-type';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Asset } from '../../entity/asset/asset.entity';
import { Channel } from '../../entity/channel/channel.entity';
import { coreEntitiesMap } from '../../entity/entities';
import { Market } from '../../entity/market/market.entity';
import { Order } from '../../entity/order/order.entity';
import { Payment } from '../../entity/payment/payment.entity';
import { PaymentMethod } from '../../entity/payment-method/payment-method.entity';
import { Refund } from '../../entity/refund/refund.entity';
import { normalizePspCode } from '../helpers/psp-normalizer.helper';
import {
    capSmallCount,
    isLargeTableBucket,
    toRangeBucket,
    toSizeBucket,
} from '../helpers/range-bucket.helper';
import {
    NormalizedPsp,
    RangeBucket,
    SizeBucket,
    SupportedDatabaseType,
    TelemetryEntityMetrics,
    TelemetryI18nMetrics,
    TelemetryOrderMetrics,
    TelemetryPaymentMetrics,
    TelemetryScaleCounts,
} from '../telemetry.types';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
// The daily heartbeat runs the entity-count sweep against a live production DB.
// Counting in bounded chunks (rather than one large Promise.all over ~100
// entities) avoids saturating the connection pool.
const ENTITY_COUNT_CHUNK_SIZE = 10;
const MAX_ACTIVE_CURRENCIES = 30;
const VALID_CURRENCY_CODES = new Set<string>(Object.values(CurrencyCode));

export interface DatabaseStorageMetrics {
    dbMajorVersion?: number;
    databaseSizeBucket?: SizeBucket;
    assetStorageSizeBucket?: SizeBucket;
}

export interface DatabaseInfo {
    databaseType: SupportedDatabaseType;
    metrics: TelemetryEntityMetrics;
    storage?: DatabaseStorageMetrics;
    payments?: TelemetryPaymentMetrics;
}

export interface DatabaseCollectionOptions {
    /**
     * Order lifecycle metrics require filtered counts on the Order table.
     * Keep them opt-in so startup telemetry avoids those queries.
     */
    includeOrderMetrics?: boolean;
    /**
     * Payment capability and active-PSP metrics query the last 30 days via
     * indexed joins on Order.orderPlacedAt. Heartbeat-only.
     */
    includePaymentMetrics?: boolean;
    /**
     * Database storage and asset size totals. Heartbeat-only.
     */
    includeStorageMetrics?: boolean;
}

interface EntityMetricsCollection {
    metrics: TelemetryEntityMetrics;
    orderCountAvailable: boolean;
}

const SCALE_ENTITY_MAP: Array<{ entity: string; field: keyof TelemetryScaleCounts }> = [
    { entity: 'Store', field: 'stores' },
    { entity: 'Market', field: 'markets' },
    { entity: 'SalesChannel', field: 'salesChannels' },
    { entity: 'Channel', field: 'channels' },
    { entity: 'StockLocation', field: 'stockLocations' },
    { entity: 'Seller', field: 'sellers' },
    { entity: 'PaymentMethod', field: 'paymentMethods' },
    { entity: 'ShippingMethod', field: 'shippingMethods' },
];

/**
 * Collects database type, entity counts, storage sizing, i18n breadth,
 * order lifecycle counts, and privacy-safe payment capability signals.
 */
@Injectable()
export class DatabaseCollector {
    constructor(
        private readonly configService: ConfigService,
        private readonly connection: TransactionalConnection,
    ) {}

    async collect(options: DatabaseCollectionOptions = {}): Promise<DatabaseInfo> {
        const databaseType = this.getDatabaseType();
        let metrics: TelemetryEntityMetrics;
        let orderCountAvailable = false;

        try {
            const collected = await this.collectEntityMetrics();
            metrics = collected.metrics;
            orderCountAvailable = collected.orderCountAvailable;
        } catch {
            metrics = { entities: {}, custom: { entityCount: 0 } };
        }

        const isLargeOrderTable = isLargeTableBucket(metrics.entities.Order);
        const isLargeAssetTable = isLargeTableBucket(metrics.entities.Asset);

        // Keep DB work sequential to minimize peak load from telemetry collection.
        const orders =
            options.includeOrderMetrics === true && orderCountAvailable
                ? await this.collectOrderMetrics(isLargeOrderTable)
                : undefined;

        const i18n = await this.collectI18nMetrics();
        if (orders) {
            metrics.orders = orders;
        }
        if (i18n) {
            metrics.i18n = i18n;
        }

        const storage = await this.collectStorageAndVersionMetrics(
            databaseType,
            options.includeStorageMetrics === true,
            isLargeAssetTable,
        );

        const payments =
            options.includePaymentMetrics === true ? await this.collectPaymentMetrics() : undefined;

        return {
            databaseType,
            metrics,
            ...(storage && { storage }),
            ...(payments && { payments }),
        };
    }

    /**
     * Collects order lifecycle metrics. Each field is resolved independently;
     * any query failure leaves that field undefined and never throws.
     *
     * `placedLast30d` uses the indexed `Order.orderPlacedAt` column and is always
     * collected even on large (>100k) Order tables. Unindexed full-table scans
     * (`placed`, `active`, `draft`, `byType`) are skipped on large tables.
     */
    private async collectOrderMetrics(
        isLargeOrderTable: boolean,
    ): Promise<TelemetryOrderMetrics | undefined> {
        try {
            const rawConnection = this.connection.rawConnection;
            if (!rawConnection?.isInitialized) {
                return undefined;
            }
            const repo = rawConnection.getRepository(Order);
            const since = new Date(Date.now() - THIRTY_DAYS_MS);
            const orders: TelemetryOrderMetrics = {};

            // Indexed range scan on Order.orderPlacedAt — safe on all table sizes.
            const placedLast30d = await this.safeBucket(() =>
                repo.count({ where: { orderPlacedAt: MoreThanOrEqual(since) } }),
            );
            if (placedLast30d) {
                orders.placedLast30d = placedLast30d;
            }

            // Skip unindexed full-table scans on >100k Order tables.
            if (!isLargeOrderTable) {
                const placed = await this.safeBucket(() =>
                    repo.count({ where: { orderPlacedAt: Not(IsNull()) } }),
                );
                const active = await this.safeBucket(() => repo.count({ where: { active: true } }));
                const draft = await this.safeBucket(() => repo.count({ where: { state: 'Draft' } }));
                const byType = await this.collectOrdersByType(repo);

                if (placed) orders.placed = placed;
                if (active) orders.active = active;
                if (draft) orders.draft = draft;
                if (byType) orders.byType = byType;
            }

            return Object.keys(orders).length > 0 ? orders : undefined;
        } catch {
            return undefined;
        }
    }

    private async collectOrdersByType(
        repo: Repository<Order>,
    ): Promise<Record<string, RangeBucket> | undefined> {
        try {
            const rows = await repo
                .createQueryBuilder('o')
                .select('o.type', 'type')
                .addSelect('COUNT(*)', 'count')
                .groupBy('o.type')
                .getRawMany<{ type: string; count: string | number }>();
            // Order.type is a plain varchar column, so allowlist against the
            // known OrderType enum values — never emit arbitrary strings that a
            // plugin or manual data fix might have written into the column.
            const allowedTypes = new Set<string>(Object.values(OrderType));
            const result: Record<string, RangeBucket> = {};
            for (const row of rows) {
                const type = String(row.type);
                const count = Number(row.count);
                if (allowedTypes.has(type) && count > 0) {
                    result[type] = toRangeBucket(count);
                }
            }
            return Object.keys(result).length > 0 ? result : undefined;
        } catch {
            return undefined;
        }
    }

    /**
     * Collects internationalization and currency breadth from both v4 Markets
     * and Channels (union of default and available codes, allowlisted ISO
     * currency codes, and tax-inclusive vs tax-exclusive pricing mix).
     */
    private async collectI18nMetrics(): Promise<TelemetryI18nMetrics | undefined> {
        try {
            const rawConnection = this.connection.rawConnection;
            if (!rawConnection?.isInitialized) {
                return undefined;
            }

            const languages = new Set<string>();
            const currencies = new Set<string>();
            let sawInclusive = false;
            let sawExclusive = false;
            let queriedAny = false;

            // Query v4 Market table first
            try {
                const marketRepo = rawConnection.getRepository(Market);
                if (typeof marketRepo?.find === 'function') {
                    const markets = await marketRepo.find({
                        select: {
                            currencyCode: true,
                            defaultLanguageCode: true,
                            availableLanguageCodes: true,
                            pricesIncludeTax: true,
                        },
                    });
                    queriedAny = true;
                    for (const market of markets) {
                        if (market.defaultLanguageCode) {
                            languages.add(market.defaultLanguageCode);
                        }
                        for (const code of market.availableLanguageCodes ?? []) {
                            languages.add(code);
                        }
                        if (market.currencyCode) {
                            currencies.add(market.currencyCode);
                        }
                        if (typeof market.pricesIncludeTax === 'boolean') {
                            if (market.pricesIncludeTax) sawInclusive = true;
                            else sawExclusive = true;
                        }
                    }
                }
            } catch {
                // Fall back to Channel table if Market query fails
            }

            // Also merge Channel table for backwards compatibility
            try {
                const channelRepo = rawConnection.getRepository(Channel);
                if (typeof channelRepo?.find === 'function') {
                    const channels = await channelRepo.find({
                        select: {
                            defaultLanguageCode: true,
                            availableLanguageCodes: true,
                            defaultCurrencyCode: true,
                            availableCurrencyCodes: true,
                            pricesIncludeTax: true,
                        },
                    });
                    queriedAny = true;
                    for (const channel of channels) {
                        if (channel.defaultLanguageCode) {
                            languages.add(channel.defaultLanguageCode);
                        }
                        for (const code of channel.availableLanguageCodes ?? []) {
                            languages.add(code);
                        }
                        if (channel.defaultCurrencyCode) {
                            currencies.add(channel.defaultCurrencyCode);
                        }
                        for (const code of channel.availableCurrencyCodes ?? []) {
                            currencies.add(code);
                        }
                        if (typeof channel.pricesIncludeTax === 'boolean') {
                            if (channel.pricesIncludeTax) sawInclusive = true;
                            else sawExclusive = true;
                        }
                    }
                }
            } catch {
                // Ignore if Channel query fails
            }

            if (!queriedAny) {
                return undefined;
            }

            const activeCurrencies = Array.from(currencies)
                .filter(code => VALID_CURRENCY_CODES.has(code))
                .sort((a, b) => a.localeCompare(b))
                .slice(0, MAX_ACTIVE_CURRENCIES);

            const i18n: TelemetryI18nMetrics = {
                languages: languages.size,
                currencies: currencies.size,
            };
            if (activeCurrencies.length > 0) {
                i18n.activeCurrencies = activeCurrencies;
            }
            if (sawInclusive && sawExclusive) {
                i18n.pricesIncludeTaxMix = 'mixed';
            } else if (sawInclusive) {
                i18n.pricesIncludeTaxMix = 'inclusive';
            } else if (sawExclusive) {
                i18n.pricesIncludeTaxMix = 'exclusive';
            }

            return i18n;
        } catch {
            return undefined;
        }
    }

    /**
     * Collects database engine major version and (on heartbeat) database & asset
     * storage size buckets via lightweight metadata / aggregate queries.
     */
    private async collectStorageAndVersionMetrics(
        databaseType: SupportedDatabaseType,
        includeSizeMetrics: boolean,
        isLargeAssetTable: boolean,
    ): Promise<DatabaseStorageMetrics | undefined> {
        try {
            const rawConnection = this.connection.rawConnection;
            if (!rawConnection?.isInitialized) {
                return undefined;
            }

            const result: DatabaseStorageMetrics = {};

            if (typeof rawConnection.query === 'function') {
                if (databaseType === 'postgres') {
                    try {
                        const sql = includeSizeMetrics
                            ? `SELECT current_setting('server_version_num') AS version_num, pg_database_size(current_database()) AS db_size`
                            : `SELECT current_setting('server_version_num') AS version_num`;
                        const rows = await rawConnection.query(sql);
                        const row = Array.isArray(rows) ? rows[0] : undefined;
                        const versionNum = Number(row?.version_num);
                        if (Number.isFinite(versionNum) && versionNum >= 10_000) {
                            result.dbMajorVersion = Math.floor(versionNum / 10_000);
                        }
                        if (includeSizeMetrics) {
                            const dbSize = Number(row?.db_size);
                            if (Number.isFinite(dbSize) && dbSize >= 0) {
                                result.databaseSizeBucket = toSizeBucket(dbSize);
                            }
                        }
                    } catch {
                        // Silently ignore permission or dialect errors
                    }
                } else if (databaseType === 'mysql' || databaseType === 'mariadb') {
                    try {
                        const rows = await rawConnection.query('SELECT VERSION() AS version');
                        const row = Array.isArray(rows) ? rows[0] : undefined;
                        const major = parseMajorVersion(row?.version);
                        if (major !== undefined) {
                            result.dbMajorVersion = major;
                        }
                    } catch {
                        // Ignore
                    }
                    if (includeSizeMetrics) {
                        try {
                            const rows = await rawConnection.query(
                                `SELECT COALESCE(SUM(data_length + index_length), 0) AS db_size FROM information_schema.tables WHERE table_schema = DATABASE()`,
                            );
                            const row = Array.isArray(rows) ? rows[0] : undefined;
                            const dbSize = Number(row?.db_size);
                            if (Number.isFinite(dbSize) && dbSize >= 0) {
                                result.databaseSizeBucket = toSizeBucket(dbSize);
                            }
                        } catch {
                            // Ignore
                        }
                    }
                } else if (databaseType === 'sqlite') {
                    try {
                        const rows = await rawConnection.query('SELECT sqlite_version() AS version');
                        const row = Array.isArray(rows) ? rows[0] : undefined;
                        const major = parseMajorVersion(row?.version);
                        if (major !== undefined) {
                            result.dbMajorVersion = major;
                        }
                    } catch {
                        // Ignore
                    }
                    if (includeSizeMetrics) {
                        try {
                            const dbPath = (this.configService.dbConnectionOptions as { database?: unknown })
                                ?.database;
                            if (
                                typeof dbPath === 'string' &&
                                dbPath.length > 0 &&
                                dbPath !== ':memory:' &&
                                fs.existsSync(dbPath)
                            ) {
                                const stat = fs.statSync(dbPath);
                                result.databaseSizeBucket = toSizeBucket(stat.size);
                            }
                        } catch {
                            // Ignore
                        }
                    }
                }
            }

            if (includeSizeMetrics && !isLargeAssetTable) {
                try {
                    const assetRepo = rawConnection.getRepository(Asset);
                    if (typeof assetRepo?.createQueryBuilder === 'function') {
                        const row = await assetRepo
                            .createQueryBuilder('a')
                            .select('COALESCE(SUM(a.fileSize), 0)', 'totalBytes')
                            .getRawOne<{ totalBytes: string | number }>();
                        const totalBytes = Number(row?.totalBytes);
                        if (Number.isFinite(totalBytes) && totalBytes >= 0) {
                            result.assetStorageSizeBucket = toSizeBucket(totalBytes);
                        }
                    }
                } catch {
                    // Ignore
                }
            }

            return Object.keys(result).length > 0 ? result : undefined;
        } catch {
            return undefined;
        }
    }

    /**
     * Collects privacy-safe payment capability and active-PSP metrics over the
     * last 30 days. Every query is anchored on the indexed `Order.orderPlacedAt`
     * column (and indexed foreign keys `Payment.orderId` / `Refund.paymentId`).
     *
     * Deliberately NEVER queries monetary totals, GMV, AOV, or decline/refund rates.
     */
    private async collectPaymentMetrics(): Promise<TelemetryPaymentMetrics | undefined> {
        try {
            const rawConnection = this.connection.rawConnection;
            if (!rawConnection?.isInitialized) {
                return undefined;
            }

            const since = new Date(Date.now() - THIRTY_DAYS_MS);
            const payments: TelemetryPaymentMetrics = {};
            const methodCodeToPsp = new Map<string, NormalizedPsp>();

            // 1. PaymentMethod configuration snapshot (tiny table)
            try {
                const pmRepo = rawConnection.getRepository(PaymentMethod);
                if (typeof pmRepo?.find === 'function') {
                    const methods = await pmRepo.find({
                        select: {
                            id: true,
                            code: true,
                            enabled: true,
                            handler: true,
                        },
                    });
                    let enabledCount = 0;
                    for (const method of methods) {
                        if (method.enabled) {
                            enabledCount++;
                        }
                        if (method.code) {
                            methodCodeToPsp.set(
                                method.code,
                                normalizePspCode(method.handler?.code ?? method.code),
                            );
                        }
                    }
                    payments.enabledMethodCount = capSmallCount(enabledCount);
                }
                if (typeof pmRepo?.createQueryBuilder === 'function') {
                    const scopedRow = await pmRepo
                        .createQueryBuilder('pm')
                        .innerJoin('pm.markets', 'm')
                        .select('pm.id', 'id')
                        .limit(1)
                        .getRawOne();
                    payments.usesMarketScopedMethods = Boolean(scopedRow);
                }
            } catch {
                // Ignore PaymentMethod snapshot failure
            }

            // 2. Last-30-day Payment breakdown by method & state (via indexed Order.orderPlacedAt)
            try {
                const paymentRepo = rawConnection.getRepository(Payment);
                if (typeof paymentRepo?.createQueryBuilder === 'function') {
                    const rows = await paymentRepo
                        .createQueryBuilder('p')
                        .innerJoin('p.order', 'o')
                        .select('p.method', 'method')
                        .addSelect('p.state', 'state')
                        .addSelect('COUNT(*)', 'count')
                        .where('o.orderPlacedAt >= :since', { since })
                        .groupBy('p.method')
                        .addGroupBy('p.state')
                        .getRawMany<{ method: string; state: string; count: string | number }>();

                    const activePsps = new Set<NormalizedPsp>();
                    const settledByPsp = new Map<NormalizedPsp, number>();
                    const totalByPsp = new Map<NormalizedPsp, number>();
                    let settledTotal = 0;
                    let sawAuthorized = false;
                    let sawSettled = false;

                    for (const row of rows) {
                        const count = Number(row.count);
                        if (!Number.isFinite(count) || count <= 0) {
                            continue;
                        }
                        const psp = methodCodeToPsp.get(row.method) ?? normalizePspCode(row.method);
                        activePsps.add(psp);
                        totalByPsp.set(psp, (totalByPsp.get(psp) ?? 0) + count);

                        if (row.state === 'Settled') {
                            sawSettled = true;
                            settledTotal += count;
                            settledByPsp.set(psp, (settledByPsp.get(psp) ?? 0) + count);
                        } else if (row.state === 'Authorized') {
                            sawAuthorized = true;
                        }
                    }

                    payments.settledPaymentsLast30d = toRangeBucket(settledTotal);
                    if (activePsps.size > 0) {
                        const sortedPsps = Array.from(activePsps).sort((a, b) => a.localeCompare(b));
                        payments.activePspsLast30d = sortedPsps;
                        payments.dummyOnlyLast30d = sortedPsps.length === 1 && sortedPsps[0] === 'dummy';

                        const rankingSource = settledByPsp.size > 0 ? settledByPsp : totalByPsp;
                        let topPsp: NormalizedPsp | undefined;
                        let topCount = -1;
                        for (const [psp, count] of rankingSource.entries()) {
                            if (count > topCount || (count === topCount && topPsp && psp < topPsp)) {
                                topPsp = psp;
                                topCount = count;
                            }
                        }
                        if (topPsp) {
                            payments.primaryPspLast30d = topPsp;
                        }
                    }

                    if (sawAuthorized && sawSettled) {
                        payments.captureMode = 'mixed';
                    } else if (sawAuthorized) {
                        payments.captureMode = 'auth-capture';
                    } else if (sawSettled) {
                        payments.captureMode = 'immediate';
                    }
                }
            } catch {
                // Ignore payment breakdown failure
            }

            // 3. Multi-payment orders check (LIMIT 1 existence check)
            try {
                const paymentRepo = rawConnection.getRepository(Payment);
                if (typeof paymentRepo?.createQueryBuilder === 'function') {
                    const multiRow = await paymentRepo
                        .createQueryBuilder('p')
                        .innerJoin('p.order', 'o')
                        .select('o.id', 'orderId')
                        .where('o.orderPlacedAt >= :since', { since })
                        .groupBy('o.id')
                        .having('COUNT(*) > 1')
                        .limit(1)
                        .getRawOne();
                    payments.hasMultiPaymentOrders = Boolean(multiRow);
                }
            } catch {
                // Ignore
            }

            // 4. Last-30-day order currencies & cross-border distinct tax countries
            try {
                const orderRepo = rawConnection.getRepository(Order);
                if (typeof orderRepo?.createQueryBuilder === 'function') {
                    const currencyRows = await orderRepo
                        .createQueryBuilder('o')
                        .select('o.currencyCode', 'currencyCode')
                        .addSelect('COUNT(*)', 'count')
                        .where('o.orderPlacedAt >= :since', { since })
                        .groupBy('o.currencyCode')
                        .getRawMany<{ currencyCode: string; count: string | number }>();

                    const validCurrencies: Array<{ code: string; count: number }> = [];
                    for (const row of currencyRows) {
                        const code = String(row.currencyCode);
                        const count = Number(row.count);
                        if (VALID_CURRENCY_CODES.has(code) && Number.isFinite(count) && count > 0) {
                            validCurrencies.push({ code, count });
                        }
                    }
                    if (validCurrencies.length > 0) {
                        validCurrencies.sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
                        payments.primaryCurrencyLast30d = validCurrencies[0].code;
                        payments.multiCurrencyOrdersLast30d = validCurrencies.length > 1;
                    }

                    const countryRow = await orderRepo
                        .createQueryBuilder('o')
                        .select('COUNT(DISTINCT o.taxCountryCode)', 'count')
                        .where('o.orderPlacedAt >= :since', { since })
                        .andWhere('o.taxCountryCode IS NOT NULL')
                        .andWhere("o.taxCountryCode != ''")
                        .getRawOne<{ count: string | number }>();
                    const countryCount = Number(countryRow?.count);
                    if (Number.isFinite(countryCount) && countryCount >= 0) {
                        payments.distinctTaxCountriesLast30d = capSmallCount(countryCount);
                    }
                }
            } catch {
                // Ignore
            }

            // 5. Refund capability booleans (no rates or amounts)
            try {
                const refundRepo = rawConnection.getRepository(Refund);
                if (typeof refundRepo?.createQueryBuilder === 'function') {
                    const refundRow = await refundRepo
                        .createQueryBuilder('r')
                        .innerJoin('r.payment', 'p')
                        .innerJoin('p.order', 'o')
                        .select('COUNT(*)', 'totalCount')
                        .addSelect('SUM(CASE WHEN r.total < p.amount THEN 1 ELSE 0 END)', 'partialCount')
                        .addSelect('SUM(CASE WHEN r.destination IS NOT NULL THEN 1 ELSE 0 END)', 'altDestCount')
                        .where('o.orderPlacedAt >= :since', { since })
                        .getRawOne<{
                            totalCount: string | number;
                            partialCount: string | number;
                            altDestCount: string | number;
                        }>();
                    if (refundRow) {
                        const totalCount = Number(refundRow.totalCount ?? 0);
                        const partialCount = Number(refundRow.partialCount ?? 0);
                        const altDestCount = Number(refundRow.altDestCount ?? 0);
                        if (Number.isFinite(totalCount)) {
                            payments.usesRefundsLast30d = totalCount > 0;
                        }
                        if (Number.isFinite(partialCount)) {
                            payments.usesPartialRefundsLast30d = partialCount > 0;
                        }
                        if (Number.isFinite(altDestCount)) {
                            payments.usesAltRefundDestinations = altDestCount > 0;
                        }
                    }
                }
            } catch {
                // Ignore
            }

            return Object.keys(payments).length > 0 ? payments : undefined;
        } catch {
            return undefined;
        }
    }

    private async safeBucket(count: () => Promise<number>): Promise<RangeBucket | undefined> {
        try {
            return toRangeBucket(await count());
        } catch {
            return undefined;
        }
    }

    private getDatabaseType(): SupportedDatabaseType {
        const dbType = getConfiguredDatabaseType(this.configService.dbConnectionOptions);
        if (dbType === 'better-sqlite3' || dbType === 'sqlite') {
            return 'sqlite';
        }
        if (dbType === 'postgres' || dbType === 'mysql' || dbType === 'mariadb') {
            return dbType;
        }
        return 'other';
    }

    private async collectEntityMetrics(): Promise<EntityMetricsCollection> {
        // Check if connection is ready before attempting to collect metrics
        const rawConnection = this.connection.rawConnection;
        if (!rawConnection?.isInitialized) {
            return {
                metrics: { entities: {}, custom: { entityCount: 0 } },
                orderCountAvailable: false,
            };
        }

        const coreEntityEntries = Object.entries(coreEntitiesMap);
        const counts = await this.countInChunks(coreEntityEntries.map(([, entity]) => entity));
        const orderIndex = coreEntityEntries.findIndex(([name]) => name === 'Order');

        const entities: Partial<Record<string, RangeBucket>> = {};
        const rawCounts = new Map<string, number>();
        coreEntityEntries.forEach(([name], index) => {
            const count = counts[index];
            if (count !== undefined) {
                entities[name] = toRangeBucket(count);
                rawCounts.set(name, count);
            }
        });

        const scale: TelemetryScaleCounts = {};
        for (const { entity, field } of SCALE_ENTITY_MAP) {
            const raw = rawCounts.get(entity);
            if (raw !== undefined) {
                scale[field] = capSmallCount(raw);
            }
        }

        const customEntities = this.getCustomEntities();
        const customEntityCount = customEntities.length;

        // Only count custom entity records if there are custom entities
        let totalCustomRecords: number | undefined;
        if (customEntityCount > 0) {
            const customCounts = await this.countInChunks(customEntities);
            if (customCounts.every((count): count is number => count !== undefined)) {
                totalCustomRecords = customCounts.reduce((sum, count) => sum + count, 0);
            }
        }

        return {
            metrics: {
                entities,
                custom: {
                    entityCount: customEntityCount,
                    ...(totalCustomRecords !== undefined && {
                        totalRecords: toRangeBucket(totalCustomRecords),
                    }),
                },
                ...(Object.keys(scale).length > 0 && { scale }),
            },
            orderCountAvailable: orderIndex !== -1 && counts[orderIndex] !== undefined,
        };
    }

    /**
     * Counts a list of entities in bounded chunks to avoid saturating the
     * connection pool during the daily heartbeat sweep.
     */
    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
    private async countInChunks(entities: Function[]): Promise<Array<number | undefined>> {
        const counts: Array<number | undefined> = [];
        for (let i = 0; i < entities.length; i += ENTITY_COUNT_CHUNK_SIZE) {
            const chunk = entities.slice(i, i + ENTITY_COUNT_CHUNK_SIZE);
            counts.push(...(await Promise.all(chunk.map(entity => this.safeCount(entity)))));
        }
        return counts;
    }

    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
    private async safeCount(entity: Function): Promise<number | undefined> {
        try {
            const rawConnection = this.connection.rawConnection;
            if (!rawConnection?.isInitialized) {
                return undefined;
            }
            return await rawConnection.getRepository(entity).count();
        } catch {
            return undefined;
        }
    }

    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
    private getCustomEntities(): Function[] {
        const entities = this.configService.dbConnectionOptions.entities;
        if (!Array.isArray(entities)) {
            return [];
        }

        const coreEntityNames = new Set(Object.keys(coreEntitiesMap));
        // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
        const customEntities: Function[] = [];

        for (const entity of entities) {
            if (typeof entity === 'function') {
                const entityName = entity.name;
                if (!coreEntityNames.has(entityName)) {
                    customEntities.push(entity);
                }
            }
        }

        return customEntities;
    }
}

function parseMajorVersion(raw: unknown): number | undefined {
    if (typeof raw !== 'string' && typeof raw !== 'number') {
        return undefined;
    }
    const match = String(raw).trim().match(/^(\d+)/);
    if (!match) {
        return undefined;
    }
    const major = Number(match[1]);
    return Number.isInteger(major) && major > 0 ? major : undefined;
}
