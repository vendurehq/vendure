import { Injectable } from '@nestjs/common';
import { OrderType } from '@vendure/common/lib/generated-types';
import { getDatabaseType, Logger, Order, RequestContext, TransactionalConnection } from '@vendure/core';
import { addDays, differenceInCalendarDays, endOfDay, format, startOfDay } from 'date-fns';

import {
    AverageOrderValueMetric,
    MetricCalculation,
    OrderCountMetric,
    OrderTotalMetric,
} from '../config/metrics-strategies.js';
import { loggerCtx } from '../constants.js';
import {
    DashboardMetricSummary,
    DashboardMetricSummaryEntry,
    DashboardMetricSummaryInput,
} from '../types.js';

export type MetricData = {
    date: Date;
    orderCount: number;
    orderTotal: number;
    averageOrderValue: number;
};

type RawMetricData = {
    date: string;
    orderCount: string | number;
    orderTotal: string | number;
    averageOrderValue: string | number;
};

type DayAggregate = {
    orderCount: number;
    orderTotal: number;
    averageOrderValue: number;
};

@Injectable()
export class MetricsService {
    metricCalculations: MetricCalculation[];

    constructor(private connection: TransactionalConnection) {
        this.metricCalculations = [
            new AverageOrderValueMetric(),
            new OrderCountMetric(),
            new OrderTotalMetric(),
        ];
    }

    async getMetrics(
        ctx: RequestContext,
        { types, startDate, endDate }: DashboardMetricSummaryInput,
    ): Promise<DashboardMetricSummary[]> {
        const calculatedStartDate = startOfDay(new Date(startDate));
        const calculatedEndDate = endOfDay(new Date(endDate));
        const scopeLabel = this.describeScope(ctx);
        Logger.verbose(
            `Calculating metrics from ${calculatedStartDate.toISOString()} to ${calculatedEndDate.toISOString()} for ${scopeLabel} for all orders`,
            loggerCtx,
        );
        const data = await this.loadData(ctx, calculatedStartDate, calculatedEndDate);
        const metrics: DashboardMetricSummary[] = [];
        for (const type of types) {
            const metric = this.metricCalculations.find(m => m.type === type);
            if (!metric) {
                continue;
            }
            // Calculate entries for each day
            const entries: DashboardMetricSummaryEntry[] = [];
            data.forEach(dataPerDay => {
                entries.push(metric.calculateEntry(ctx, dataPerDay));
            });
            // Create metric with calculated entries
            metrics.push({
                title: metric.getTitle(ctx),
                type: metric.type,
                entries,
            });
        }
        return metrics;
    }

    async loadData(ctx: RequestContext, startDate: Date, endDate: Date): Promise<Map<string, MetricData>> {
        const nrOfDays = differenceInCalendarDays(endDate, startDate) + 1;
        const hasSellerScope = ctx.seller?.id != null;
        const hasStoreScope = ctx.store?.id != null;

        // Fail closed if a non-global context has neither a Seller nor a Store (e.g. an administrator
        // with only Store permissions whose request names no Store, when there are several Stores)
        if (!hasSellerScope && !hasStoreScope && !ctx.isGlobal) {
            return this.buildDateSeries(startDate, nrOfDays, new Map());
        }

        const orderRepo = this.connection.getRepository(ctx, Order);
        const dateExpression = this.getDateExpression();
        const qb = orderRepo
            .createQueryBuilder('order')
            .select(dateExpression, 'date')
            .addSelect('COUNT(order.id)', 'orderCount')
            .addSelect('COALESCE(SUM(order.totalWithTax), 0)', 'orderTotal')
            .addSelect('COALESCE(ROUND(AVG(order.totalWithTax)), 0)', 'averageOrderValue')
            .where('order.orderPlacedAt >= :startDate', { startDate: startDate.toISOString() })
            .andWhere('order.orderPlacedAt <= :endDate', { endDate: endDate.toISOString() });

        if (hasSellerScope) {
            qb.andWhere('order.sellerId = :sellerId', { sellerId: ctx.seller!.id });
            if (hasStoreScope) {
                qb.andWhere('order.storeId = :storeId', { storeId: ctx.store!.id });
            }
        } else {
            // Split Seller sub-orders share storeId with their parent Aggregate order; exclude them
            // in Store and Global scopes so multi-vendor orders are not double-counted.
            qb.andWhere('order.type != :sellerOrderType', { sellerOrderType: OrderType.Seller });
            if (hasStoreScope) {
                qb.andWhere('order.storeId = :storeId', { storeId: ctx.store!.id });
            }
        }

        const rows: RawMetricData[] = await qb
            .groupBy(dateExpression)
            .orderBy(dateExpression, 'ASC')
            .getRawMany();

        Logger.verbose(
            `Finished aggregating order metrics for ${this.describeScope(ctx)} for ${rows.length} days`,
            loggerCtx,
        );

        const metricsByDate = new Map<string, DayAggregate>(
            rows.map(row => [
                row.date,
                {
                    orderCount: Number(row.orderCount),
                    orderTotal: Number(row.orderTotal),
                    averageOrderValue: Number(row.averageOrderValue),
                },
            ]),
        );

        return this.buildDateSeries(startDate, nrOfDays, metricsByDate);
    }

    private buildDateSeries(
        startDate: Date,
        nrOfDays: number,
        metricsByDate: ReadonlyMap<string, DayAggregate>,
    ): Map<string, MetricData> {
        const dataPerDay = new Map<string, MetricData>();
        for (let i = 0; i < nrOfDays; i++) {
            const currentDate = addDays(startDate, i);
            const dateKey = format(currentDate, 'yyyy-MM-dd');
            const data = metricsByDate.get(dateKey);

            dataPerDay.set(dateKey, {
                date: currentDate,
                orderCount: data?.orderCount ?? 0,
                orderTotal: data?.orderTotal ?? 0,
                averageOrderValue: data?.averageOrderValue ?? 0,
            });
        }
        return dataPerDay;
    }

    describeScope(ctx: RequestContext): string {
        const storeLabel = ctx.store?.code ?? (ctx.store?.id != null ? String(ctx.store.id) : undefined);
        if (ctx.seller?.id != null) {
            return storeLabel
                ? `seller ${String(ctx.seller.id)} in store ${storeLabel}`
                : `seller ${String(ctx.seller.id)}`;
        }
        if (storeLabel) {
            return `store ${storeLabel}`;
        }
        if (ctx.isGlobal) {
            return 'global scope';
        }
        return 'unscoped context';
    }

    private getDateExpression(): string {
        switch (getDatabaseType(this.connection.rawConnection)) {
            case 'postgres':
            case 'aurora-postgres':
                // orderPlacedAt is timestamptz: TO_CHAR would otherwise use the session timezone.
                // UTC days, as on MySQL/MariaDB (dates stored in UTC) and SQLite.
                return `TO_CHAR(order.orderPlacedAt AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
            case 'mysql':
            case 'mariadb':
                return `DATE_FORMAT(order.orderPlacedAt, '%Y-%m-%d')`;
            case 'better-sqlite3':
            case 'sqlite':
            case 'sqljs':
                return `STRFTIME('%Y-%m-%d', order.orderPlacedAt)`;
            default:
                return 'DATE(order.orderPlacedAt)';
        }
    }
}
