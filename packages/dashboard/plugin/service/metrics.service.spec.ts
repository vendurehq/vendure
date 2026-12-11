import { OrderType } from '@vendure/common/lib/generated-types';
import { RequestContext, TransactionalConnection } from '@vendure/core';
import { addDays, endOfDay, format, startOfDay } from 'date-fns';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DashboardMetricType } from '../types.js';

import { MetricsService } from './metrics.service.js';

describe('Dashboard MetricsService', () => {
    const queryBuilder = {
        select: vi.fn(),
        addSelect: vi.fn(),
        where: vi.fn(),
        andWhere: vi.fn(),
        groupBy: vi.fn(),
        orderBy: vi.fn(),
        getRawMany: vi.fn(),
    };
    const repository = {
        createQueryBuilder: vi.fn(() => queryBuilder),
    };
    const connection = {
        getRepository: vi.fn(() => repository),
        rawConnection: {
            options: {
                type: 'postgres',
            },
        },
    };
    const storeCtx = {
        store: { id: 1, code: 'default-store' },
        isGlobal: false,
    } as unknown as RequestContext;

    beforeEach(() => {
        vi.clearAllMocks();
        connection.rawConnection.options.type = 'postgres';
        for (const method of [
            queryBuilder.select,
            queryBuilder.addSelect,
            queryBuilder.where,
            queryBuilder.andWhere,
            queryBuilder.groupBy,
            queryBuilder.orderBy,
        ]) {
            method.mockReturnValue(queryBuilder);
        }
    });

    it('calculates all metrics from database aggregates containing more than 1000 orders', async () => {
        const date = new Date('2026-07-15T12:00:00.000Z');
        const dateKey = format(startOfDay(date), 'yyyy-MM-dd');
        queryBuilder.getRawMany.mockResolvedValue([
            {
                date: dateKey,
                orderCount: '1501',
                orderTotal: '3002000',
                averageOrderValue: '2000',
            },
        ]);
        const service = new MetricsService(connection as unknown as TransactionalConnection);

        const result = await service.getMetrics(storeCtx, {
            startDate: date.toISOString(),
            endDate: date.toISOString(),
            types: [
                DashboardMetricType.OrderCount,
                DashboardMetricType.OrderTotal,
                DashboardMetricType.AverageOrderValue,
            ],
        });

        expect(result.find(metric => metric.type === DashboardMetricType.OrderCount)?.entries[0].value).toBe(
            1501,
        );
        expect(result.find(metric => metric.type === DashboardMetricType.OrderTotal)?.entries[0].value).toBe(
            3002000,
        );
        expect(
            result.find(metric => metric.type === DashboardMetricType.AverageOrderValue)?.entries[0].value,
        ).toBe(2000);
        expect(queryBuilder.select).toHaveBeenCalledWith(
            `TO_CHAR(order.orderPlacedAt AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
            'date',
        );
        // totalWithTax includes the surcharges, which subTotalWithTax does not
        expect(queryBuilder.addSelect).toHaveBeenCalledWith(
            'COALESCE(SUM(order.totalWithTax), 0)',
            'orderTotal',
        );
        expect(queryBuilder.addSelect).toHaveBeenCalledWith(
            'COALESCE(ROUND(AVG(order.totalWithTax)), 0)',
            'averageOrderValue',
        );
        expect(queryBuilder.groupBy).toHaveBeenCalledWith(
            `TO_CHAR(order.orderPlacedAt AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
        );
        expect(queryBuilder.getRawMany).toHaveBeenCalledOnce();
    });

    it('fills gaps in multi-day results, scopes by store, and excludes split Seller sub-orders', async () => {
        const startDate = new Date('2026-07-14T12:00:00.000Z');
        const endDate = new Date('2026-07-18T12:00:00.000Z');
        const normalizedStart = startOfDay(startDate);
        const normalizedEnd = endOfDay(endDate);
        queryBuilder.getRawMany.mockResolvedValue([
            {
                date: format(normalizedStart, 'yyyy-MM-dd'),
                orderCount: '10',
                orderTotal: '20000',
                averageOrderValue: '2000',
            },
            {
                date: format(addDays(normalizedStart, 2), 'yyyy-MM-dd'),
                orderCount: '4',
                orderTotal: '12000',
                averageOrderValue: '3000',
            },
        ]);
        const service = new MetricsService(connection as unknown as TransactionalConnection);

        const result = await service.getMetrics(storeCtx, {
            startDate: startDate.toISOString(),
            endDate: endDate.toISOString(),
            types: [DashboardMetricType.OrderCount, DashboardMetricType.OrderTotal],
        });

        expect(result.find(metric => metric.type === DashboardMetricType.OrderCount)?.entries).toEqual([
            expect.objectContaining({ value: 10 }),
            expect.objectContaining({ value: 0 }),
            expect.objectContaining({ value: 4 }),
            expect.objectContaining({ value: 0 }),
            expect.objectContaining({ value: 0 }),
        ]);
        expect(queryBuilder.where).toHaveBeenCalledWith('order.orderPlacedAt >= :startDate', {
            startDate: normalizedStart.toISOString(),
        });
        expect(queryBuilder.andWhere).toHaveBeenNthCalledWith(1, 'order.orderPlacedAt <= :endDate', {
            endDate: normalizedEnd.toISOString(),
        });
        expect(queryBuilder.andWhere).toHaveBeenNthCalledWith(2, 'order.type != :sellerOrderType', {
            sellerOrderType: OrderType.Seller,
        });
        expect(queryBuilder.andWhere).toHaveBeenNthCalledWith(3, 'order.storeId = :storeId', {
            storeId: 1,
        });
    });

    it('scopes by sellerId only in Seller-without-Store scope', async () => {
        const sellerOnlyCtx = {
            seller: { id: 7 },
            store: undefined,
            isGlobal: false,
        } as unknown as RequestContext;
        queryBuilder.getRawMany.mockResolvedValue([]);
        const service = new MetricsService(connection as unknown as TransactionalConnection);
        const start = startOfDay(new Date('2026-07-15T12:00:00.000Z'));
        const end = endOfDay(new Date('2026-07-15T12:00:00.000Z'));

        await service.loadData(sellerOnlyCtx, start, end);

        expect(queryBuilder.andWhere).toHaveBeenCalledTimes(2);
        expect(queryBuilder.andWhere).toHaveBeenNthCalledWith(2, 'order.sellerId = :sellerId', {
            sellerId: 7,
        });
        expect(service.describeScope(sellerOnlyCtx)).toBe('seller 7');
    });

    it('scopes by both sellerId and storeId in Seller+Store scope', async () => {
        const sellerInStoreCtx = {
            seller: { id: 7 },
            store: { id: 2, code: 'eu-store' },
            isGlobal: false,
        } as unknown as RequestContext;
        queryBuilder.getRawMany.mockResolvedValue([]);
        const service = new MetricsService(connection as unknown as TransactionalConnection);
        const start = startOfDay(new Date('2026-07-15T12:00:00.000Z'));
        const end = endOfDay(new Date('2026-07-15T12:00:00.000Z'));

        await service.loadData(sellerInStoreCtx, start, end);

        expect(queryBuilder.andWhere).toHaveBeenCalledTimes(3);
        expect(queryBuilder.andWhere).toHaveBeenNthCalledWith(2, 'order.sellerId = :sellerId', {
            sellerId: 7,
        });
        expect(queryBuilder.andWhere).toHaveBeenNthCalledWith(3, 'order.storeId = :storeId', {
            storeId: 2,
        });
        expect(service.describeScope(sellerInStoreCtx)).toBe('seller 7 in store eu-store');
    });

    it('aggregates across all Stores while excluding split Seller sub-orders in Global scope', async () => {
        const globalCtx = {
            seller: undefined,
            store: undefined,
            isGlobal: true,
        } as unknown as RequestContext;
        queryBuilder.getRawMany.mockResolvedValue([]);
        const service = new MetricsService(connection as unknown as TransactionalConnection);
        const start = startOfDay(new Date('2026-07-15T12:00:00.000Z'));
        const end = endOfDay(new Date('2026-07-15T12:00:00.000Z'));

        await service.loadData(globalCtx, start, end);

        expect(queryBuilder.andWhere).toHaveBeenCalledTimes(2);
        expect(queryBuilder.andWhere).toHaveBeenNthCalledWith(2, 'order.type != :sellerOrderType', {
            sellerOrderType: OrderType.Seller,
        });
        expect(service.describeScope(globalCtx)).toBe('global scope');
    });

    it('fails closed with zeroed metrics when a non-global context has neither Store nor Seller', async () => {
        const emptyCtx = {
            seller: undefined,
            store: undefined,
            isGlobal: false,
        } as unknown as RequestContext;
        const service = new MetricsService(connection as unknown as TransactionalConnection);
        const start = startOfDay(new Date('2026-07-15T12:00:00.000Z'));
        const end = endOfDay(new Date('2026-07-16T12:00:00.000Z'));

        const data = await service.loadData(emptyCtx, start, end);

        expect(connection.getRepository).not.toHaveBeenCalled();
        expect(queryBuilder.getRawMany).not.toHaveBeenCalled();
        expect([...data.values()].map(d => [d.orderCount, d.orderTotal, d.averageOrderValue])).toEqual([
            [0, 0, 0],
            [0, 0, 0],
        ]);
        expect(service.describeScope(emptyCtx)).toBe('unscoped context');
    });

    it.each([
        ['postgres', `TO_CHAR(order.orderPlacedAt AT TIME ZONE 'UTC', 'YYYY-MM-DD')`],
        ['aurora-postgres', `TO_CHAR(order.orderPlacedAt AT TIME ZONE 'UTC', 'YYYY-MM-DD')`],
        ['mysql', `DATE_FORMAT(order.orderPlacedAt, '%Y-%m-%d')`],
        ['mariadb', `DATE_FORMAT(order.orderPlacedAt, '%Y-%m-%d')`],
        ['better-sqlite3', `STRFTIME('%Y-%m-%d', order.orderPlacedAt)`],
        ['sqlite', `STRFTIME('%Y-%m-%d', order.orderPlacedAt)`],
        ['sqljs', `STRFTIME('%Y-%m-%d', order.orderPlacedAt)`],
    ])('formats dates as strings for the %s driver', async (databaseType, dateExpression) => {
        connection.rawConnection.options.type = databaseType;
        queryBuilder.getRawMany.mockResolvedValue([]);
        const service = new MetricsService(connection as unknown as TransactionalConnection);

        await service.loadData(
            storeCtx,
            startOfDay(new Date('2026-07-15T12:00:00.000Z')),
            endOfDay(new Date('2026-07-15T12:00:00.000Z')),
        );

        expect(queryBuilder.select).toHaveBeenCalledWith(dateExpression, 'date');
        expect(queryBuilder.groupBy).toHaveBeenCalledWith(dateExpression);
    });
});
