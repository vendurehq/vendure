import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigService } from '../../config/config.service';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Asset } from '../../entity/asset/asset.entity';
import { Channel } from '../../entity/channel/channel.entity';
import { coreEntitiesMap } from '../../entity/entities';
import { Market } from '../../entity/market/market.entity';
import { Order } from '../../entity/order/order.entity';
import { PaymentMethod } from '../../entity/payment-method/payment-method.entity';
import { Payment } from '../../entity/payment/payment.entity';
import { Refund } from '../../entity/refund/refund.entity';

import { DatabaseCollector } from './database.collector';

describe('DatabaseCollector', () => {
    let collector: DatabaseCollector;
    let mockConfigService: Record<string, any>;
    let mockConnection: Partial<TransactionalConnection>;
    let mockRepository: { count: ReturnType<typeof vi.fn> };

    beforeEach(() => {
        mockRepository = { count: vi.fn().mockResolvedValue(50) };
        mockConnection = {
            rawConnection: {
                isInitialized: true,
                getRepository: vi.fn().mockReturnValue(mockRepository),
            } as any,
        };
        mockConfigService = {
            dbConnectionOptions: {
                type: 'postgres',
                entities: [],
            } as any,
            entityOptions: { moneyStrategy: {} },
        };
        collector = new DatabaseCollector(
            mockConfigService as ConfigService,
            mockConnection as TransactionalConnection,
        );
    });

    describe('database type normalization', () => {
        it('normalizes "better-sqlite3" to "sqlite"', async () => {
            mockConfigService.dbConnectionOptions = { type: 'better-sqlite3', entities: [] } as any;

            const result = await collector.collect();

            expect(result.databaseType).toBe('sqlite');
        });

        it('normalizes "sqlite" to "sqlite"', async () => {
            mockConfigService.dbConnectionOptions = { type: 'sqlite', entities: [] } as any;

            const result = await collector.collect();

            expect(result.databaseType).toBe('sqlite');
        });

        it('passes through "postgres"', async () => {
            mockConfigService.dbConnectionOptions = { type: 'postgres', entities: [] } as any;

            const result = await collector.collect();

            expect(result.databaseType).toBe('postgres');
        });

        it('passes through "mysql"', async () => {
            mockConfigService.dbConnectionOptions = { type: 'mysql', entities: [] } as any;

            const result = await collector.collect();

            expect(result.databaseType).toBe('mysql');
        });

        it('passes through "mariadb"', async () => {
            mockConfigService.dbConnectionOptions = { type: 'mariadb', entities: [] } as any;

            const result = await collector.collect();

            expect(result.databaseType).toBe('mariadb');
        });

        it('defaults to "other" for unsupported database types', async () => {
            mockConfigService.dbConnectionOptions = { type: 'oracle', entities: [] } as any;

            const result = await collector.collect();

            expect(result.databaseType).toBe('other');
        });
    });

    describe('entity metrics collection', () => {
        it('collects metrics for all core entities', async () => {
            const result = await collector.collect();

            const coreEntityNames = Object.keys(coreEntitiesMap);
            for (const name of coreEntityNames) {
                expect(result.metrics.entities[name]).toBeDefined();
            }
        });

        it('calls toRangeBucket for entity counts', async () => {
            // Verify that the collector uses range buckets (the actual bucket logic
            // is tested in range-bucket.helper.spec.ts)
            mockRepository.count.mockResolvedValue(0);

            const result = await collector.collect();

            // Count of 0 should result in '0' bucket
            expect(result.metrics.entities.Product).toBe('0');
        });

        it('omits entity metrics whose count fails', async () => {
            mockRepository.count.mockRejectedValue(new Error('Database error'));

            const result = await collector.collect();

            expect(result.metrics.entities.Product).toBeUndefined();
        });
    });

    describe('custom entity detection', () => {
        it('counts custom entities without collecting names', async () => {
            class CustomEntity {}
            class AnotherCustomEntity {}

            mockConfigService.dbConnectionOptions = {
                type: 'postgres',
                entities: [...Object.values(coreEntitiesMap), CustomEntity, AnotherCustomEntity],
            } as any;

            const result = await collector.collect();

            expect(result.metrics.custom.entityCount).toBe(2);
        });

        it('returns 0 custom entities when only core entities are present', async () => {
            mockConfigService.dbConnectionOptions = {
                type: 'postgres',
                entities: Object.values(coreEntitiesMap),
            } as any;

            const result = await collector.collect();

            expect(result.metrics.custom.entityCount).toBe(0);
            expect(result.metrics.custom.totalRecords).toBeUndefined();
        });

        it('includes totalRecords for custom entities when present', async () => {
            class CustomEntity {}
            mockRepository.count.mockResolvedValue(150);

            mockConfigService.dbConnectionOptions = {
                type: 'postgres',
                entities: [...Object.values(coreEntitiesMap), CustomEntity],
            } as any;

            const result = await collector.collect();

            expect(result.metrics.custom.entityCount).toBe(1);
            expect(result.metrics.custom.totalRecords).toBe('101-1k');
        });

        it('handles non-array entities config', async () => {
            mockConfigService.dbConnectionOptions = {
                type: 'postgres',
                entities: undefined,
            } as any;

            const result = await collector.collect();

            expect(result.metrics.custom.entityCount).toBe(0);
        });

        it('filters out non-function entities (string paths)', async () => {
            mockConfigService.dbConnectionOptions = {
                type: 'postgres',
                entities: [...Object.values(coreEntitiesMap), 'string-entity-path', { notAFunction: true }],
            } as any;

            const result = await collector.collect();

            expect(result.metrics.custom.entityCount).toBe(0);
        });

        it('sums total records from all custom entities', async () => {
            class CustomEntity1 {}
            class CustomEntity2 {}
            class CustomEntity3 {}

            const coreEntityCount = Object.keys(coreEntitiesMap).length;
            let callCount = 0;
            mockRepository.count.mockImplementation(() => {
                callCount++;
                // Core entities return 50, custom entities return specific values
                if (callCount > coreEntityCount) {
                    // Custom entity counts: 100, 200, 300 = 600 total
                    const customIndex = callCount - coreEntityCount;
                    return Promise.resolve(customIndex * 100);
                }
                return Promise.resolve(50);
            });

            mockConfigService.dbConnectionOptions = {
                type: 'postgres',
                entities: [...Object.values(coreEntitiesMap), CustomEntity1, CustomEntity2, CustomEntity3],
            } as any;

            const result = await collector.collect();

            expect(result.metrics.custom.entityCount).toBe(3);
            // 100 + 200 + 300 = 600 falls into '101-1k' bucket
            expect(result.metrics.custom.totalRecords).toBe('101-1k');
        });

        it('omits totalRecords when any custom entity count fails', async () => {
            class CustomEntity1 {}
            class CustomEntity2 {}

            const coreEntityCount = Object.keys(coreEntitiesMap).length;
            let callCount = 0;
            mockRepository.count.mockImplementation(() => {
                callCount++;
                if (callCount === coreEntityCount + 2) {
                    return Promise.reject(new Error('Database error'));
                }
                return Promise.resolve(100);
            });
            mockConfigService.dbConnectionOptions = {
                type: 'postgres',
                entities: [...Object.values(coreEntitiesMap), CustomEntity1, CustomEntity2],
            } as any;

            const result = await collector.collect();

            expect(result.metrics.custom.entityCount).toBe(2);
            expect(result.metrics.custom.totalRecords).toBeUndefined();
        });
    });

    describe('order metrics', () => {
        // Values returned by orderRepo.count keyed by the query it represents.
        // The collector queries all four via distinct `where` clauses, and the
        // core entity-count pass also calls count() with no options.
        let counts: {
            placed: number | Error;
            active: number | Error;
            draft: number | Error;
            placedLast30d: number;
        };
        let totalOrders: number | Error;
        let getRawMany: ReturnType<typeof vi.fn>;
        let orderRepo: { count: ReturnType<typeof vi.fn>; createQueryBuilder: ReturnType<typeof vi.fn> };

        function resolveCount(options?: any): Promise<number> {
            const where = options?.where;
            if (!where) {
                // Core entity-count pass (repo.count() with no options)
                return totalOrders instanceof Error
                    ? Promise.reject(totalOrders)
                    : Promise.resolve(totalOrders);
            }
            let value: number | Error;
            if ('active' in where) {
                value = counts.active;
            } else if ('state' in where) {
                value = counts.draft;
            } else if ('orderPlacedAt' in where) {
                // Not(IsNull()) → placed ; MoreThanOrEqual(date) → placedLast30d
                value =
                    where.orderPlacedAt?.type === 'moreThanOrEqual' ? counts.placedLast30d : counts.placed;
            } else {
                value = 0;
            }
            return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
        }

        beforeEach(() => {
            counts = { placed: 0, active: 0, draft: 0, placedLast30d: 0 };
            totalOrders = 50;
            getRawMany = vi.fn().mockResolvedValue([]);
            const queryBuilder: any = {
                select: vi.fn().mockReturnThis(),
                addSelect: vi.fn().mockReturnThis(),
                groupBy: vi.fn().mockReturnThis(),
                getRawMany,
            };
            orderRepo = {
                count: vi.fn().mockImplementation(resolveCount),
                createQueryBuilder: vi.fn().mockReturnValue(queryBuilder),
            };
            // Route Order queries to orderRepo; everything else uses the default count repo
            (mockConnection.rawConnection as any).getRepository = vi
                .fn()
                .mockImplementation((entity: any) => {
                    if (entity === Order) {
                        return orderRepo;
                    }
                    return mockRepository;
                });
        });

        it('buckets placed / active / draft / placedLast30d counts', async () => {
            counts = { placed: 250, active: 3, draft: 0, placedLast30d: 120 };

            const result = await collector.collect({ includeOrderMetrics: true });

            expect(result.metrics.orders?.placed).toBe('101-1k');
            expect(result.metrics.orders?.active).toBe('1-100');
            expect(result.metrics.orders?.draft).toBe('0');
            expect(result.metrics.orders?.placedLast30d).toBe('101-1k');
        });

        it('buckets order counts by type and omits empty types', async () => {
            getRawMany.mockResolvedValue([
                { type: 'Regular', count: '4200' },
                { type: 'Seller', count: '5' },
                { type: 'Aggregate', count: '0' },
            ]);

            const result = await collector.collect({ includeOrderMetrics: true });

            expect(result.metrics.orders?.byType).toEqual({
                Regular: '1k-10k',
                Seller: '1-100',
            });
        });

        it('drops order-type keys that are not known OrderType enum values', async () => {
            getRawMany.mockResolvedValue([
                { type: 'Regular', count: '10' },
                // A rogue value a plugin or manual data fix could have written
                { type: 'super-secret-internal-type', count: '99' },
                { type: '', count: '5' },
            ]);

            const result = await collector.collect({ includeOrderMetrics: true });

            expect(result.metrics.orders?.byType).toEqual({ Regular: '1-100' });
        });

        it('leaves byType undefined when only unknown types are present', async () => {
            getRawMany.mockResolvedValue([{ type: 'not-a-real-type', count: '42' }]);

            const result = await collector.collect({ includeOrderMetrics: true });

            expect(result.metrics.orders?.byType).toBeUndefined();
        });

        it('leaves a single field undefined when its query fails, keeping the others', async () => {
            counts = { placed: 10, active: new Error('boom'), draft: 2, placedLast30d: 5 };

            const result = await collector.collect({ includeOrderMetrics: true });

            expect(result.metrics.orders?.placed).toBe('1-100');
            expect(result.metrics.orders?.active).toBeUndefined();
            expect(result.metrics.orders?.draft).toBe('1-100');
        });

        it('omits orders entirely when the DB is not initialized', async () => {
            (mockConnection.rawConnection as any).isInitialized = false;

            const result = await collector.collect({ includeOrderMetrics: true });

            expect(result.metrics.orders).toBeUndefined();
        });

        it('does not collect order metrics unless explicitly requested', async () => {
            const result = await collector.collect();

            expect(result.metrics.orders).toBeUndefined();
            expect(orderRepo.count).toHaveBeenCalledTimes(1);
            expect(getRawMany).not.toHaveBeenCalled();
        });

        it('collects indexed placedLast30d but skips full-table scans for Order tables in the 100k-1M+ buckets', async () => {
            totalOrders = 100_001;
            counts = { placed: 90_000, active: 20, draft: 5, placedLast30d: 4500 };

            const result = await collector.collect({ includeOrderMetrics: true });

            expect(result.metrics.entities.Order).toBe('100k-1M');
            expect(result.metrics.orders).toEqual({ placedLast30d: '1k-10k' });
            // 1 total count + 1 indexed placedLast30d count (no unindexed active/draft/placed/byType scans)
            expect(orderRepo.count).toHaveBeenCalledTimes(2);
            expect(getRawMany).not.toHaveBeenCalled();
        });

        it('skips order metrics when the total Order count fails', async () => {
            totalOrders = new Error('count failed');

            const result = await collector.collect({ includeOrderMetrics: true });

            expect(result.metrics.entities.Order).toBeUndefined();
            expect(result.metrics.orders).toBeUndefined();
            expect(orderRepo.count).toHaveBeenCalledTimes(1);
            expect(getRawMany).not.toHaveBeenCalled();
        });
    });

    describe('i18n metrics', () => {
        beforeEach(() => {
            const channelRepo = {
                find: vi.fn().mockResolvedValue([
                    {
                        defaultLanguageCode: 'en',
                        availableLanguageCodes: ['en', 'de'],
                        defaultCurrencyCode: 'USD',
                        availableCurrencyCodes: ['USD', 'EUR'],
                    },
                    {
                        defaultLanguageCode: 'de',
                        availableLanguageCodes: ['de', 'fr'],
                        defaultCurrencyCode: 'EUR',
                        availableCurrencyCodes: ['EUR', 'GBP'],
                    },
                ]),
            };
            (mockConnection.rawConnection as any).getRepository = vi
                .fn()
                .mockImplementation((entity: any) => {
                    if (entity === Channel) {
                        return channelRepo;
                    }
                    return mockRepository;
                });
        });

        it('counts distinct languages and currencies across channels and returns allowlisted activeCurrencies', async () => {
            const result = await collector.collect();

            // languages: en, de, fr → 3 ; currencies: USD, EUR, GBP → 3
            expect(result.metrics.i18n).toEqual({
                languages: 3,
                currencies: 3,
                activeCurrencies: ['EUR', 'GBP', 'USD'],
            });
        });

        it('tolerates channels with null available* columns', async () => {
            (mockConnection.rawConnection as any).getRepository = vi
                .fn()
                .mockImplementation((entity: any) => {
                    if (entity === Channel) {
                        return {
                            find: vi.fn().mockResolvedValue([
                                {
                                    defaultLanguageCode: 'en',
                                    availableLanguageCodes: null,
                                    defaultCurrencyCode: 'USD',
                                    availableCurrencyCodes: null,
                                },
                            ]),
                        };
                    }
                    return mockRepository;
                });

            const result = await collector.collect();

            expect(result.metrics.i18n).toEqual({
                languages: 1,
                currencies: 1,
                activeCurrencies: ['USD'],
            });
        });

        it('collects v4 Market currencies, languages, and pricesIncludeTaxMix', async () => {
            const marketRepo = {
                find: vi.fn().mockResolvedValue([
                    {
                        currencyCode: 'EUR',
                        defaultLanguageCode: 'de',
                        availableLanguageCodes: ['de', 'en'],
                        pricesIncludeTax: true,
                    },
                    {
                        currencyCode: 'USD',
                        defaultLanguageCode: 'en',
                        availableLanguageCodes: ['en'],
                        pricesIncludeTax: false,
                    },
                ]),
            };
            (mockConnection.rawConnection as any).getRepository = vi
                .fn()
                .mockImplementation((entity: any) => {
                    if (entity === Market) {
                        return marketRepo;
                    }
                    return mockRepository;
                });

            const result = await collector.collect();

            expect(result.metrics.i18n).toEqual({
                languages: 2,
                currencies: 2,
                activeCurrencies: ['EUR', 'USD'],
                pricesIncludeTaxMix: 'mixed',
            });
        });
    });

    describe('scale counts, storage sizing, and payment capabilities (schema v3)', () => {
        it('sends the annualised settled volume range only when includePaymentVolume is set', async () => {
            const volumeQb: any = {
                innerJoin: vi.fn().mockReturnThis(),
                select: vi.fn().mockReturnThis(),
                addSelect: vi.fn().mockReturnThis(),
                where: vi.fn().mockReturnThis(),
                andWhere: vi.fn().mockReturnThis(),
                groupBy: vi.fn().mockReturnThis(),
                addGroupBy: vi.fn().mockReturnThis(),
                having: vi.fn().mockReturnThis(),
                limit: vi.fn().mockReturnThis(),
                getRawOne: vi.fn().mockResolvedValue(undefined),
                getRawMany: vi.fn().mockResolvedValue([]),
            };
            const paymentRepo = {
                count: vi.fn().mockResolvedValue(300),
                createQueryBuilder: vi.fn().mockReturnValue(volumeQb),
            };
            (mockConnection.rawConnection as any).getRepository = vi
                .fn()
                .mockImplementation((entity: any) => (entity === Payment ? paymentRepo : mockRepository));

            const withoutVolume = await collector.collect({ includePaymentMetrics: true });
            expect(withoutVolume.payments?.annualizedVolumeEurBucket).toBeUndefined();

            volumeQb.getRawMany.mockImplementation(() =>
                Promise.resolve(
                    volumeQb.andWhere.mock.calls.some((call: any[]) => call[1]?.state === 'Settled')
                        ? [{ currencyCode: 'EUR', total: '90000000' }]
                        : [],
                ),
            );
            const withVolume = await collector.collect({
                includePaymentMetrics: true,
                includePaymentVolume: true,
            });
            expect(withVolume.payments?.annualizedVolumeEurBucket).toBe('10M-20M');
            expect(volumeQb.addSelect).toHaveBeenCalledWith('COALESCE(SUM(p.amount), 0)', 'total');
        });

        it('collects capped exact scale counts from core entity counts', async () => {
            mockRepository.count.mockResolvedValue(4);

            const result = await collector.collect();

            expect(result.metrics.scale).toEqual({
                stores: 4,
                markets: 4,
                salesChannels: 4,
                channels: 4,
                stockLocations: 4,
                sellers: 4,
                paymentMethods: 4,
                shippingMethods: 4,
            });
        });

        it('collects Postgres major version, DB size bucket, and asset storage size bucket', async () => {
            const assetQb: any = {
                select: vi.fn().mockReturnThis(),
                getRawOne: vi.fn().mockResolvedValue({ totalBytes: String(2 * 1024 * 1024 * 1024) }),
            };
            (mockConnection.rawConnection as any).query = vi
                .fn()
                .mockResolvedValue([{ version_num: '160004', db_size: String(500 * 1024 * 1024) }]);
            (mockConnection.rawConnection as any).getRepository = vi
                .fn()
                .mockImplementation((entity: any) => {
                    if (entity === Asset) {
                        return { count: vi.fn().mockResolvedValue(250), createQueryBuilder: () => assetQb };
                    }
                    return mockRepository;
                });

            const result = await collector.collect({ includeStorageMetrics: true });

            expect(result.storage).toEqual({
                dbMajorVersion: 16,
                databaseSizeBucket: '100MB-1GB',
                assetStorageSizeBucket: '1-10GB',
            });
        });

        it('collects privacy-safe 30d payment capability metrics without monetary totals', async () => {
            const pmRepo = {
                count: vi.fn().mockResolvedValue(3),
                find: vi.fn().mockResolvedValue([
                    { id: 1, code: 'card', enabled: true, handler: { code: 'stripe-payment-handler' } },
                    { id: 2, code: 'ideal', enabled: true, handler: { code: 'mollie-payment-handler' } },
                    { id: 3, code: 'legacy', enabled: false, handler: { code: 'acme-custom-pay' } },
                ]),
                createQueryBuilder: vi.fn().mockReturnValue({
                    innerJoin: vi.fn().mockReturnThis(),
                    select: vi.fn().mockReturnThis(),
                    limit: vi.fn().mockReturnThis(),
                    getRawOne: vi.fn().mockResolvedValue({ id: 1 }),
                }),
            };

            let paymentQbCall = 0;
            const paymentRepo = {
                count: vi.fn().mockResolvedValue(300),
                createQueryBuilder: vi.fn().mockImplementation(() => {
                    paymentQbCall++;
                    if (paymentQbCall === 1) {
                        return {
                            innerJoin: vi.fn().mockReturnThis(),
                            select: vi.fn().mockReturnThis(),
                            addSelect: vi.fn().mockReturnThis(),
                            where: vi.fn().mockReturnThis(),
                            groupBy: vi.fn().mockReturnThis(),
                            addGroupBy: vi.fn().mockReturnThis(),
                            getRawMany: vi.fn().mockResolvedValue([
                                { method: 'card', state: 'Settled', count: '180' },
                                { method: 'ideal', state: 'Authorized', count: '20' },
                            ]),
                        };
                    }
                    return {
                        innerJoin: vi.fn().mockReturnThis(),
                        select: vi.fn().mockReturnThis(),
                        where: vi.fn().mockReturnThis(),
                        groupBy: vi.fn().mockReturnThis(),
                        having: vi.fn().mockReturnThis(),
                        limit: vi.fn().mockReturnThis(),
                        getRawOne: vi.fn().mockResolvedValue({ orderId: 42 }),
                    };
                }),
            };

            let orderQbCall = 0;
            const orderRepo = {
                count: vi.fn().mockResolvedValue(200),
                createQueryBuilder: vi.fn().mockImplementation(() => {
                    orderQbCall++;
                    if (orderQbCall === 1) {
                        return {
                            select: vi.fn().mockReturnThis(),
                            addSelect: vi.fn().mockReturnThis(),
                            where: vi.fn().mockReturnThis(),
                            groupBy: vi.fn().mockReturnThis(),
                            getRawMany: vi.fn().mockResolvedValue([
                                { currencyCode: 'EUR', count: '150' },
                                { currencyCode: 'USD', count: '50' },
                            ]),
                        };
                    }
                    return {
                        select: vi.fn().mockReturnThis(),
                        where: vi.fn().mockReturnThis(),
                        andWhere: vi.fn().mockReturnThis(),
                        getRawOne: vi.fn().mockResolvedValue({ count: '7' }),
                    };
                }),
            };

            const refundRepo = {
                count: vi.fn().mockResolvedValue(12),
                createQueryBuilder: vi.fn().mockReturnValue({
                    innerJoin: vi.fn().mockReturnThis(),
                    select: vi.fn().mockReturnThis(),
                    addSelect: vi.fn().mockReturnThis(),
                    where: vi.fn().mockReturnThis(),
                    getRawOne: vi.fn().mockResolvedValue({
                        totalCount: '4',
                        partialCount: '1',
                        altDestCount: '2',
                    }),
                }),
            };

            (mockConnection.rawConnection as any).getRepository = vi
                .fn()
                .mockImplementation((entity: any) => {
                    if (entity === PaymentMethod) return pmRepo;
                    if (entity === Payment) return paymentRepo;
                    if (entity === Order) return orderRepo;
                    if (entity === Refund) return refundRepo;
                    return mockRepository;
                });

            const result = await collector.collect({ includePaymentMetrics: true });

            expect(result.payments).toEqual({
                enabledMethodCount: 2,
                usesMarketScopedMethods: true,
                settledPaymentsLast30d: '101-1k',
                activePspsLast30d: ['mollie', 'stripe'],
                primaryPspLast30d: 'stripe',
                dummyOnlyLast30d: false,
                captureMode: 'mixed',
                hasMultiPaymentOrders: true,
                primaryCurrencyLast30d: 'EUR',
                multiCurrencyOrdersLast30d: true,
                distinctTaxCountriesLast30d: 7,
                usesRefundsLast30d: true,
                usesPartialRefundsLast30d: true,
                usesAltRefundDestinations: true,
            });
        });
    });
});
