import { TZDate } from '@date-fns/tz';
import { Injectable } from '@nestjs/common';
import {
    getDatabaseType,
    Logger,
    Order,
    RequestContext,
    TransactionalConnection,
    UserInputError,
} from '@vendure/core';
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
        { types, startDate, endDate, timeZone }: DashboardMetricSummaryInput,
    ): Promise<DashboardMetricSummary[]> {
        if (timeZone != null) {
            try {
                if (!timeZone) throw new RangeError();
                new Intl.DateTimeFormat('en', { timeZone }).format();
            } catch {
                throw new UserInputError('error.invalid-metrics-timezone', { timeZone });
            }
        }
        const calculatedStartDate = startOfDay(
            timeZone ? new TZDate(startDate, timeZone) : new Date(startDate),
        );
        const calculatedEndDate = endOfDay(timeZone ? new TZDate(endDate, timeZone) : new Date(endDate));
        Logger.verbose(
            `Calculating metrics from ${calculatedStartDate.toISOString()} to ${calculatedEndDate.toISOString()} for channel ${
                ctx.channel.token
            } for all orders`,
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
        const orderRepo = this.connection.getRepository(ctx, Order);

        const nrOfDays = differenceInCalendarDays(endDate, startDate) + 1;

        // CASE parameters occur in SELECT, GROUP BY and ORDER BY. Bound each
        // query below SQLite's conservative 999-variable limit and avoid an
        // increasingly expensive CASE for unrestricted custom date ranges.
        if (startDate instanceof TZDate && nrOfDays > 90) {
            const result = new Map<string, MetricData>();
            for (let offset = 0; offset < nrOfDays; offset += 90) {
                const chunkStart = startOfDay(addDays(startDate, offset));
                const chunkEnd = offset + 90 < nrOfDays ? endOfDay(addDays(startDate, offset + 89)) : endDate;
                const chunk = await this.loadData(ctx, chunkStart, chunkEnd);
                chunk.forEach((value, key) => result.set(key, value));
            }
            return result;
        }

        // Use explicit UTC boundaries for each local day, including DST transitions.
        // CASE keeps the aggregation portable across all supported databases.
        const boundaries = Array.from({ length: nrOfDays }, (_, i) =>
            startDate instanceof TZDate ? startOfDay(addDays(startDate, i)) : addDays(startDate, i),
        );
        const parameters: Record<string, any> = {};
        const dateColumn = orderRepo.metadata.findColumnWithPropertyName('orderPlacedAt')!;
        const databaseDate = (date: Date) =>
            this.connection.rawConnection.driver.preparePersistentValue(new Date(date.getTime()), dateColumn);
        const dateExpression =
            startDate instanceof TZDate
                ? `CASE ${boundaries
                      .map((date, i) => {
                          parameters[`dayStart${i}`] = databaseDate(date);
                          parameters[`dayEnd${i}`] = databaseDate(startOfDay(addDays(date, 1)));
                          parameters[`dayKey${i}`] = format(date, 'yyyy-MM-dd');
                          return `WHEN order.orderPlacedAt >= :dayStart${i} AND order.orderPlacedAt < :dayEnd${i} THEN :dayKey${i}`;
                      })
                      .join(' ')} END`
                : this.getDateExpression();
        const rows: RawMetricData[] = await orderRepo
            .createQueryBuilder('order')
            .select(dateExpression, 'date')
            .setParameters(parameters)
            .addSelect('COUNT(order.id)', 'orderCount')
            .addSelect('COALESCE(SUM(order.subTotalWithTax + order.shippingWithTax), 0)', 'orderTotal')
            .addSelect(
                'COALESCE(ROUND(AVG(order.subTotalWithTax + order.shippingWithTax)), 0)',
                'averageOrderValue',
            )
            .innerJoin('order.channels', 'orderChannel')
            .where('orderChannel.id = :channelId', { channelId: ctx.channelId })
            .andWhere('order.orderPlacedAt >= :startDate', { startDate: databaseDate(startDate) })
            .andWhere('order.orderPlacedAt <= :endDate', { endDate: databaseDate(endDate) })
            .groupBy(dateExpression)
            .orderBy(dateExpression, 'ASC')
            .getRawMany();

        Logger.verbose(
            `Finished aggregating order metrics for channel ${ctx.channel.token} for ${rows.length} days`,
            loggerCtx,
        );

        const dataPerDay = new Map<string, MetricData>();
        const metricsByDate = new Map(
            rows.map(row => [
                row.date,
                {
                    orderCount: Number(row.orderCount),
                    orderTotal: Number(row.orderTotal),
                    averageOrderValue: Number(row.averageOrderValue),
                },
            ]),
        );

        // Create a map entry for each day in the range
        for (let i = 0; i < nrOfDays; i++) {
            const currentDate =
                startDate instanceof TZDate ? startOfDay(addDays(startDate, i)) : addDays(startDate, i);
            const dateKey = format(currentDate, 'yyyy-MM-dd');

            const data = metricsByDate.get(dateKey);

            dataPerDay.set(dateKey, {
                date: new Date(currentDate.getTime()),
                orderCount: data?.orderCount ?? 0,
                orderTotal: data?.orderTotal ?? 0,
                averageOrderValue: data?.averageOrderValue ?? 0,
            });
        }

        return dataPerDay;
    }

    private getDateExpression(): string {
        switch (getDatabaseType(this.connection.rawConnection)) {
            case 'postgres':
                return `TO_CHAR(order.orderPlacedAt, 'YYYY-MM-DD')`;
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
