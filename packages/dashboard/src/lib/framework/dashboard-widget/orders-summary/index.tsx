import { AnimatedCurrency, AnimatedNumber } from '@/vdb/components/shared/animated-number.js';
import { api } from '@/vdb/graphql/api.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { differenceInDays, subDays } from 'date-fns';
import { useMemo } from 'react';
import { DashboardBaseWidget } from '../base-widget.js';
import { INSIGHTS_WIDGET_QUERY_KEY } from '@/vdb/hooks/use-insights-refresh.js';
import { useWidgetFilters } from '@/vdb/hooks/use-widget-filters.js';
import { orderSummaryQuery } from './order-summary-widget.graphql.js';

const WIDGET_ID = 'orders-summary-widget';
const ORDER_COUNT_METRIC = 'OrderCount';
const ORDER_TOTAL_METRIC = 'OrderTotal';

interface PercentageChangeProps {
    value: number;
}

function getMetricTotal(
    data: ResultOf<typeof orderSummaryQuery> | undefined,
    type: typeof ORDER_COUNT_METRIC | typeof ORDER_TOTAL_METRIC,
): number {
    const entries = data?.dashboardMetricSummary.find(metric => metric.type === type)?.entries;
    return entries?.reduce((total, entry) => total + entry.value, 0) ?? 0;
}

function PercentageChange({ value }: PercentageChangeProps) {
    const isZero = value === 0;
    const isPositive = value > 0;
    const colorClass = isZero ? 'text-muted-foreground' : isPositive ? 'text-success' : 'text-destructive';
    const arrow = isZero ? null : isPositive ? '↑' : '↓';

    return (
        <p className={`text-sm ${colorClass}`}>
            {arrow} <AnimatedNumber value={Math.abs(value)} />%
        </p>
    );
}

export function OrdersSummaryWidget() {
    const { t } = useLingui();
    const { dateRange } = useWidgetFilters();
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

    const variables = useMemo(() => {
        const rangeLength = differenceInDays(dateRange.to, dateRange.from) + 1;
        // For the previous period, we go back by the same range length
        const previousStart = subDays(dateRange.from, rangeLength);
        const previousEnd = subDays(dateRange.to, rangeLength);

        return {
            start: dateRange.from.toISOString(),
            end: dateRange.to.toISOString(),
            previousStart: previousStart.toISOString(),
            previousEnd: previousEnd.toISOString(),
        };
    }, [dateRange]);

    const { data } = useQuery({
        queryKey: [INSIGHTS_WIDGET_QUERY_KEY, 'orders-summary', dateRange, timeZone],
        queryFn: () =>
            api.query(orderSummaryQuery, {
                timeZone,
                start: variables.start,
                end: variables.end,
            }),
    });

    const { data: previousData } = useQuery({
        queryKey: [INSIGHTS_WIDGET_QUERY_KEY, 'orders-summary', 'previous', dateRange, timeZone],
        queryFn: () =>
            api.query(orderSummaryQuery, {
                timeZone,
                start: variables.previousStart,
                end: variables.previousEnd,
            }),
    });

    const calculatePercentChange = (current: number, previous: number) => {
        if (previous === 0) return 0;
        return ((current - previous) / previous) * 100;
    };

    const currentTotalOrders = getMetricTotal(data, ORDER_COUNT_METRIC);
    const previousTotalOrders = getMetricTotal(previousData, ORDER_COUNT_METRIC);
    const currentRevenue = getMetricTotal(data, ORDER_TOTAL_METRIC);
    const previousRevenue = getMetricTotal(previousData, ORDER_TOTAL_METRIC);

    const orderChange = calculatePercentChange(currentTotalOrders, previousTotalOrders);
    const revenueChange = calculatePercentChange(currentRevenue, previousRevenue);

    return (
        <DashboardBaseWidget
            id={WIDGET_ID}
            title={t`Orders Summary`}
            description={t`Your orders summary`}
        >
            <div className="@container h-full">
                <div className="flex flex-col h-full @md:flex-row gap-8 items-center justify-center @md:justify-evenly text-center tabular-nums">
                    <div className="flex flex-col lg:gap-2">
                        <p className="lg:text-lg text-muted-foreground"><Trans>Total Orders</Trans></p>
                        <p className="text-xl @md:text-3xl font-semibold">
                            <AnimatedNumber
                                animationConfig={{ mass: 0.01, stiffness: 90, damping: 3 }}
                                value={currentTotalOrders}
                            />
                        </p>
                        <PercentageChange value={orderChange} />
                    </div>
                    <div className="flex flex-col lg:gap-2">
                        <p className="lg:text-lg text-muted-foreground"><Trans>Total Revenue</Trans></p>
                        <p className="text-xl @md:text-3xl font-semibold">
                            <AnimatedCurrency
                                animationConfig={{ mass: 0.01, stiffness: 90, damping: 3 }}
                                value={currentRevenue}
                            />
                        </p>
                        <PercentageChange value={revenueChange} />
                    </div>
                </div>
            </div>
        </DashboardBaseWidget>
    );
}
