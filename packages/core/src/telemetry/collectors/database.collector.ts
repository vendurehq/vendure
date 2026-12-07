import { Injectable } from '@nestjs/common';
import { CurrencyCode, OrderType } from '@vendure/common/lib/generated-types';
import fs from 'node:fs';
import {
    type DataSource,
    type FindManyOptions,
    IsNull,
    MoreThanOrEqual,
    Not,
    type ObjectLiteral,
    type Repository,
} from 'typeorm';

import { ConfigService } from '../../config/config.service';
import { getMoneyPrecision } from '../../config/entity/money-strategy';
import { getDatabaseType as getConfiguredDatabaseType } from '../../connection/database-type';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Asset } from '../../entity/asset/asset.entity';
import { Channel } from '../../entity/channel/channel.entity';
import { coreEntitiesMap } from '../../entity/entities';
import { Market } from '../../entity/market/market.entity';
import { Order } from '../../entity/order/order.entity';
import { PaymentMethod } from '../../entity/payment-method/payment-method.entity';
import { Payment } from '../../entity/payment/payment.entity';
import { Refund } from '../../entity/refund/refund.entity';
import { SettledVolumeRow, toAnnualizedVolumeBucket } from '../helpers/payment-volume.helper';
import { normalizePspCode } from '../helpers/psp-normalizer.helper';
import {
    capSmallCount,
    isLargeTableBucket,
    toRangeBucket,
    toSizeBucket,
} from '../helpers/range-bucket.helper';
import {
    NormalizedPsp,
    PaymentVolumeBucket,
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
     * Annualised settled payment volume range. Heartbeat-only, and only for
     * installations that are not linked to Vendure Console and have not opted out.
     */
    includePaymentVolume?: boolean;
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
            options.includePaymentMetrics === true
                ? await this.collectPaymentMetrics(options.includePaymentVolume === true)
                : undefined;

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
        const rawConnection = this.getInitializedConnection();
        if (!rawConnection) {
            return undefined;
        }
        const markets = await safely(() =>
            findIfSupported(rawConnection.getRepository(Market), {
                select: {
                    currencyCode: true,
                    defaultLanguageCode: true,
                    availableLanguageCodes: true,
                    pricesIncludeTax: true,
                },
            }),
        );
        // Channels are merged in as well for backwards compatibility
        const channels = await safely(() =>
            findIfSupported(rawConnection.getRepository(Channel), {
                select: {
                    defaultLanguageCode: true,
                    availableLanguageCodes: true,
                    defaultCurrencyCode: true,
                    availableCurrencyCodes: true,
                    pricesIncludeTax: true,
                },
            }),
        );
        if (!markets && !channels) {
            return undefined;
        }
        const sources: I18nSource[] = [
            ...(markets ?? []).map(market => ({
                languages: [market.defaultLanguageCode, ...(market.availableLanguageCodes ?? [])],
                currencies: [market.currencyCode],
                pricesIncludeTax: market.pricesIncludeTax,
            })),
            ...(channels ?? []).map(channel => ({
                languages: [channel.defaultLanguageCode, ...(channel.availableLanguageCodes ?? [])],
                currencies: [channel.defaultCurrencyCode, ...(channel.availableCurrencyCodes ?? [])],
                pricesIncludeTax: channel.pricesIncludeTax,
            })),
        ];
        return buildI18nMetrics(sources);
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
        const rawConnection = this.getInitializedConnection();
        if (!rawConnection) {
            return undefined;
        }
        const versionAndSize =
            typeof rawConnection.query === 'function'
                ? await this.queryDatabaseVersionAndSize(rawConnection, databaseType, includeSizeMetrics)
                : {};
        const assetStorageSizeBucket =
            includeSizeMetrics && !isLargeAssetTable
                ? await safely(() => this.queryAssetStorageSize(rawConnection))
                : undefined;
        return compact<DatabaseStorageMetrics>({ ...versionAndSize, assetStorageSizeBucket });
    }

    private async queryDatabaseVersionAndSize(
        rawConnection: DataSource,
        databaseType: SupportedDatabaseType,
        includeSizeMetrics: boolean,
    ): Promise<DatabaseStorageMetrics> {
        switch (databaseType) {
            case 'postgres': {
                const row = await queryFirstRow(
                    rawConnection,
                    includeSizeMetrics
                        ? `SELECT current_setting('server_version_num') AS version_num, pg_database_size(current_database()) AS db_size`
                        : `SELECT current_setting('server_version_num') AS version_num`,
                );
                const versionNum = Number(row?.version_num);
                return {
                    dbMajorVersion:
                        Number.isFinite(versionNum) && versionNum >= 10_000
                            ? Math.floor(versionNum / 10_000)
                            : undefined,
                    databaseSizeBucket: includeSizeMetrics ? toValidSizeBucket(row?.db_size) : undefined,
                };
            }
            case 'mysql':
            case 'mariadb': {
                const versionRow = await queryFirstRow(rawConnection, 'SELECT VERSION() AS version');
                const sizeRow = includeSizeMetrics
                    ? await queryFirstRow(
                          rawConnection,
                          `SELECT COALESCE(SUM(data_length + index_length), 0) AS db_size FROM information_schema.tables WHERE table_schema = DATABASE()`,
                      )
                    : undefined;
                return {
                    dbMajorVersion: parseMajorVersion(versionRow?.version),
                    databaseSizeBucket: toValidSizeBucket(sizeRow?.db_size),
                };
            }
            case 'sqlite': {
                const versionRow = await queryFirstRow(rawConnection, 'SELECT sqlite_version() AS version');
                return {
                    dbMajorVersion: parseMajorVersion(versionRow?.version),
                    databaseSizeBucket: includeSizeMetrics ? this.getSqliteFileSize() : undefined,
                };
            }
            default:
                return {};
        }
    }

    private getSqliteFileSize(): SizeBucket | undefined {
        try {
            const dbPath = (this.configService.dbConnectionOptions as { database?: unknown })?.database;
            if (typeof dbPath !== 'string' || dbPath.length === 0 || dbPath === ':memory:') {
                return undefined;
            }
            return fs.existsSync(dbPath) ? toSizeBucket(fs.statSync(dbPath).size) : undefined;
        } catch {
            return undefined;
        }
    }

    private async queryAssetStorageSize(rawConnection: DataSource): Promise<SizeBucket | undefined> {
        const assetRepo = rawConnection.getRepository(Asset);
        if (typeof assetRepo?.createQueryBuilder !== 'function') {
            return undefined;
        }
        const row = await assetRepo
            .createQueryBuilder('a')
            .select('COALESCE(SUM(a.fileSize), 0)', 'totalBytes')
            .getRawOne<{ totalBytes: string | number }>();
        return toValidSizeBucket(row?.totalBytes);
    }

    /**
     * Collects privacy-safe payment capability and active-PSP metrics over the
     * last 30 days. Every query is anchored on the indexed `Order.orderPlacedAt`
     * column (and indexed foreign keys `Payment.orderId` / `Refund.paymentId`).
     * Each query fails independently, so one failure only drops its own fields.
     *
     * Never sends exact monetary totals, GMV, AOV, or decline/refund rates. With
     * `includeVolume`, the settled volume is summed in the database and only a
     * wide annualised EUR range leaves the server.
     */
    private async collectPaymentMetrics(
        includeVolume: boolean,
    ): Promise<TelemetryPaymentMetrics | undefined> {
        const rawConnection = this.getInitializedConnection();
        if (!rawConnection) {
            return undefined;
        }
        const since = new Date(Date.now() - THIRTY_DAYS_MS);
        const methods = await safely(() => this.queryPaymentMethods(rawConnection));
        const methodCodeToPsp = methods?.methodCodeToPsp ?? new Map<string, NormalizedPsp>();
        return compact<TelemetryPaymentMetrics>({
            enabledMethodCount: methods?.enabledMethodCount,
            usesMarketScopedMethods: await safely(() => this.queryUsesMarketScopedMethods(rawConnection)),
            ...(await safely(() => this.queryPaymentBreakdown(rawConnection, since, methodCodeToPsp))),
            hasMultiPaymentOrders: await safely(() => this.queryHasMultiPaymentOrders(rawConnection, since)),
            ...(await safely(() => this.queryOrderCurrencies(rawConnection, since))),
            distinctTaxCountriesLast30d: await safely(() =>
                this.queryDistinctTaxCountries(rawConnection, since),
            ),
            ...(await safely(() => this.queryRefundUsage(rawConnection, since))),
            annualizedVolumeEurBucket: includeVolume
                ? await safely(() => this.queryAnnualizedVolume(rawConnection, since))
                : undefined,
        });
    }

    /**
     * Sums settled payment amounts per order currency for the last 30 days and
     * converts the totals to an annualised EUR range.
     */
    private async queryAnnualizedVolume(
        rawConnection: DataSource,
        since: Date,
    ): Promise<PaymentVolumeBucket | undefined> {
        const repo = rawConnection.getRepository(Payment);
        if (typeof repo?.createQueryBuilder !== 'function') {
            return undefined;
        }
        const rows = await repo
            .createQueryBuilder('p')
            .innerJoin('p.order', 'o')
            .select('o.currencyCode', 'currencyCode')
            .addSelect('COALESCE(SUM(p.amount), 0)', 'total')
            .where('o.orderPlacedAt >= :since', { since })
            .andWhere('p.state = :state', { state: 'Settled' })
            .groupBy('o.currencyCode')
            .getRawMany<SettledVolumeRow>();
        return toAnnualizedVolumeBucket(
            rows,
            getMoneyPrecision(this.configService.entityOptions.moneyStrategy),
        );
    }

    private async queryPaymentMethods(
        rawConnection: DataSource,
    ): Promise<{ enabledMethodCount: number; methodCodeToPsp: Map<string, NormalizedPsp> } | undefined> {
        const methods = await findIfSupported(rawConnection.getRepository(PaymentMethod), {
            select: { id: true, code: true, enabled: true, handler: true },
        });
        if (!methods) {
            return undefined;
        }
        const methodCodeToPsp = new Map<string, NormalizedPsp>();
        for (const method of methods) {
            if (method.code) {
                methodCodeToPsp.set(method.code, normalizePspCode(method.handler?.code ?? method.code));
            }
        }
        return {
            enabledMethodCount: capSmallCount(methods.filter(method => method.enabled).length),
            methodCodeToPsp,
        };
    }

    private async queryUsesMarketScopedMethods(rawConnection: DataSource): Promise<boolean | undefined> {
        const repo = rawConnection.getRepository(PaymentMethod);
        if (typeof repo?.createQueryBuilder !== 'function') {
            return undefined;
        }
        const row = await repo
            .createQueryBuilder('pm')
            .innerJoin('pm.markets', 'm')
            .select('pm.id', 'id')
            .limit(1)
            .getRawOne();
        return Boolean(row);
    }

    /**
     * Last-30-day Payment breakdown by method and state.
     */
    private async queryPaymentBreakdown(
        rawConnection: DataSource,
        since: Date,
        methodCodeToPsp: Map<string, NormalizedPsp>,
    ): Promise<TelemetryPaymentMetrics | undefined> {
        const repo = rawConnection.getRepository(Payment);
        if (typeof repo?.createQueryBuilder !== 'function') {
            return undefined;
        }
        const rows = await repo
            .createQueryBuilder('p')
            .innerJoin('p.order', 'o')
            .select('p.method', 'method')
            .addSelect('p.state', 'state')
            .addSelect('COUNT(*)', 'count')
            .where('o.orderPlacedAt >= :since', { since })
            .groupBy('p.method')
            .addGroupBy('p.state')
            .getRawMany<PaymentBreakdownRow>();
        return summarizePaymentBreakdown(rows, methodCodeToPsp);
    }

    /**
     * Existence check (LIMIT 1) for any order placed in the last 30 days with more than one Payment.
     */
    private async queryHasMultiPaymentOrders(
        rawConnection: DataSource,
        since: Date,
    ): Promise<boolean | undefined> {
        const repo = rawConnection.getRepository(Payment);
        if (typeof repo?.createQueryBuilder !== 'function') {
            return undefined;
        }
        const row = await repo
            .createQueryBuilder('p')
            .innerJoin('p.order', 'o')
            .select('o.id', 'orderId')
            .where('o.orderPlacedAt >= :since', { since })
            .groupBy('o.id')
            .having('COUNT(*) > 1')
            .limit(1)
            .getRawOne();
        return Boolean(row);
    }

    private async queryOrderCurrencies(
        rawConnection: DataSource,
        since: Date,
    ): Promise<
        Pick<TelemetryPaymentMetrics, 'primaryCurrencyLast30d' | 'multiCurrencyOrdersLast30d'> | undefined
    > {
        const repo = rawConnection.getRepository(Order);
        if (typeof repo?.createQueryBuilder !== 'function') {
            return undefined;
        }
        const rows = await repo
            .createQueryBuilder('o')
            .select('o.currencyCode', 'currencyCode')
            .addSelect('COUNT(*)', 'count')
            .where('o.orderPlacedAt >= :since', { since })
            .groupBy('o.currencyCode')
            .getRawMany<{ currencyCode: string; count: string | number }>();
        const validCurrencies = rows
            .map(row => ({ code: String(row.currencyCode), count: Number(row.count) }))
            .filter(
                ({ code, count }) => VALID_CURRENCY_CODES.has(code) && Number.isFinite(count) && count > 0,
            )
            .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
        if (validCurrencies.length === 0) {
            return undefined;
        }
        return {
            primaryCurrencyLast30d: validCurrencies[0].code,
            multiCurrencyOrdersLast30d: validCurrencies.length > 1,
        };
    }

    private async queryDistinctTaxCountries(
        rawConnection: DataSource,
        since: Date,
    ): Promise<number | undefined> {
        const repo = rawConnection.getRepository(Order);
        if (typeof repo?.createQueryBuilder !== 'function') {
            return undefined;
        }
        const row = await repo
            .createQueryBuilder('o')
            .select('COUNT(DISTINCT o.taxCountryCode)', 'count')
            .where('o.orderPlacedAt >= :since', { since })
            .andWhere('o.taxCountryCode IS NOT NULL')
            .andWhere("o.taxCountryCode != ''")
            .getRawOne<{ count: string | number }>();
        const count = Number(row?.count);
        return Number.isFinite(count) && count >= 0 ? capSmallCount(count) : undefined;
    }

    /**
     * Refund capability booleans (no rates or amounts).
     */
    private async queryRefundUsage(
        rawConnection: DataSource,
        since: Date,
    ): Promise<
        | Pick<
              TelemetryPaymentMetrics,
              'usesRefundsLast30d' | 'usesPartialRefundsLast30d' | 'usesAltRefundDestinations'
          >
        | undefined
    > {
        const repo = rawConnection.getRepository(Refund);
        if (typeof repo?.createQueryBuilder !== 'function') {
            return undefined;
        }
        const row = await repo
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
        if (!row) {
            return undefined;
        }
        return {
            usesRefundsLast30d: isPositiveCount(row.totalCount),
            usesPartialRefundsLast30d: isPositiveCount(row.partialCount),
            usesAltRefundDestinations: isPositiveCount(row.altDestCount),
        };
    }

    private getInitializedConnection(): DataSource | undefined {
        try {
            const rawConnection = this.connection.rawConnection;
            return rawConnection?.isInitialized ? rawConnection : undefined;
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

interface I18nSource {
    languages: Array<string | null | undefined>;
    currencies: Array<string | null | undefined>;
    pricesIncludeTax?: boolean;
}

interface PaymentBreakdownRow {
    method: string;
    state: string;
    count: string | number;
}

/**
 * Runs `fn` and returns `undefined` if it throws. Telemetry never lets a
 * failed query affect the rest of the payload.
 */
async function safely<T>(fn: () => Promise<T>): Promise<T | undefined> {
    try {
        return await fn();
    } catch {
        return undefined;
    }
}

/**
 * Drops `undefined` fields and returns `undefined` when nothing is left.
 */
function compact<T extends object>(obj: T): T | undefined {
    const entries = Object.entries(obj).filter(([, value]) => value !== undefined);
    return entries.length > 0 ? (Object.fromEntries(entries) as T) : undefined;
}

function findIfSupported<T extends ObjectLiteral>(
    repo: Repository<T> | undefined,
    options: FindManyOptions<T>,
): Promise<T[] | undefined> {
    return typeof repo?.find === 'function' ? repo.find(options) : Promise.resolve(undefined);
}

async function queryFirstRow(
    rawConnection: DataSource,
    sql: string,
): Promise<Record<string, unknown> | undefined> {
    const rows = await safely<unknown>(() => rawConnection.query(sql));
    return Array.isArray(rows) ? rows[0] : undefined;
}

function toValidSizeBucket(raw: unknown): SizeBucket | undefined {
    const bytes = Number(raw);
    return Number.isFinite(bytes) && bytes >= 0 ? toSizeBucket(bytes) : undefined;
}

function isPositiveCount(raw: unknown): boolean | undefined {
    const count = Number(raw ?? 0);
    return Number.isFinite(count) ? count > 0 : undefined;
}

/**
 * Describes which of two flags occurred: both, only the first, or only the second.
 */
function describeMix<T>(
    first: boolean,
    second: boolean,
    labels: { both: T; first: T; second: T },
): T | undefined {
    if (first && second) {
        return labels.both;
    }
    if (first) {
        return labels.first;
    }
    return second ? labels.second : undefined;
}

function buildI18nMetrics(sources: I18nSource[]): TelemetryI18nMetrics {
    const languages = new Set(sources.flatMap(source => source.languages).filter(Boolean));
    const currencies = new Set(sources.flatMap(source => source.currencies).filter(Boolean));
    const taxFlags = new Set(sources.map(source => source.pricesIncludeTax));
    const activeCurrencies = Array.from(currencies)
        .filter((code): code is string => VALID_CURRENCY_CODES.has(code as string))
        .sort((a, b) => a.localeCompare(b))
        .slice(0, MAX_ACTIVE_CURRENCIES);
    const i18n: TelemetryI18nMetrics = {
        languages: languages.size,
        currencies: currencies.size,
    };
    if (activeCurrencies.length > 0) {
        i18n.activeCurrencies = activeCurrencies;
    }
    const pricesIncludeTaxMix = describeMix(taxFlags.has(true), taxFlags.has(false), {
        both: 'mixed' as const,
        first: 'inclusive' as const,
        second: 'exclusive' as const,
    });
    if (pricesIncludeTaxMix) {
        i18n.pricesIncludeTaxMix = pricesIncludeTaxMix;
    }
    return i18n;
}

function summarizePaymentBreakdown(
    rows: PaymentBreakdownRow[],
    methodCodeToPsp: Map<string, NormalizedPsp>,
): TelemetryPaymentMetrics {
    const totalByPsp = new Map<NormalizedPsp, number>();
    const settledByPsp = new Map<NormalizedPsp, number>();
    const states = new Set<string>();
    for (const row of rows) {
        const count = Number(row.count);
        if (!Number.isFinite(count) || count <= 0) {
            continue;
        }
        const psp = methodCodeToPsp.get(row.method) ?? normalizePspCode(row.method);
        totalByPsp.set(psp, (totalByPsp.get(psp) ?? 0) + count);
        states.add(row.state);
        if (row.state === 'Settled') {
            settledByPsp.set(psp, (settledByPsp.get(psp) ?? 0) + count);
        }
    }
    const settledTotal = Array.from(settledByPsp.values()).reduce((sum, count) => sum + count, 0);
    const result: TelemetryPaymentMetrics = {
        settledPaymentsLast30d: toRangeBucket(settledTotal),
    };
    const activePsps = Array.from(totalByPsp.keys()).sort((a, b) => a.localeCompare(b));
    if (activePsps.length > 0) {
        result.activePspsLast30d = activePsps;
        result.dummyOnlyLast30d = activePsps.length === 1 && activePsps[0] === 'dummy';
        result.primaryPspLast30d = pickTopPsp(settledByPsp.size > 0 ? settledByPsp : totalByPsp);
    }
    const captureMode = describeMix(states.has('Authorized'), states.has('Settled'), {
        both: 'mixed' as const,
        first: 'auth-capture' as const,
        second: 'immediate' as const,
    });
    if (captureMode) {
        result.captureMode = captureMode;
    }
    return result;
}

/**
 * The PSP with the highest count. Ties go to the alphabetically first PSP.
 */
function pickTopPsp(countByPsp: Map<NormalizedPsp, number>): NormalizedPsp | undefined {
    return Array.from(countByPsp.entries()).sort(
        ([pspA, countA], [pspB, countB]) => countB - countA || pspA.localeCompare(pspB),
    )[0]?.[0];
}

function parseMajorVersion(raw: unknown): number | undefined {
    if (typeof raw !== 'string' && typeof raw !== 'number') {
        return undefined;
    }
    const match = /^(\d+)/.exec(String(raw).trim());
    if (!match) {
        return undefined;
    }
    const major = Number(match[1]);
    return Number.isInteger(major) && major > 0 ? major : undefined;
}
