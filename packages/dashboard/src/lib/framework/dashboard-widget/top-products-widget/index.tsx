import { SegmentedControl, SegmentedControlItem } from '@/vdb/components/ui/segmented-control.js';
import { EmptyState, ErrorState } from '@/vdb/components/ui/state-views.js';
import { INSIGHTS_WIDGET_QUERY_KEY } from '@/vdb/hooks/use-insights-refresh.js';
import { useInsightsWidgetScope } from '@/vdb/hooks/use-insights-widget-scope.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useWidgetConfig } from '@/vdb/hooks/use-widget-config.js';
import { useWidgetFilters } from '@/vdb/hooks/use-widget-filters.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
    ListRow,
    ListRowChevron,
    ListRowContent,
    ListRowLeading,
    ListRowLink,
    ListRowTrailing,
} from '@vendure-io/ui/components/molecules/list-row';
import { Package } from 'lucide-react';
import { useMemo } from 'react';

import { DashboardBaseWidget } from '../base-widget.js';
import { eachPurchaseOnce } from '../placed-orders-filter.js';
import { useOrdersCurrency } from '../use-orders-currency.js';
import { ListRowsSkeleton } from '../widget-skeletons.js';

import { topProductsOrdersQuery } from './top-products-widget.graphql.js';

const WIDGET_ID = 'top-products-widget';
// Only the most recent ORDER_SAMPLE_SIZE orders are aggregated, so on high-volume stores
// products that only sold earlier in the range may be missed.
const ORDER_SAMPLE_SIZE = 100;
const TOP_N = 8;

type TopProductsMetric = 'quantity' | 'revenue';

interface TopProductsWidgetConfig extends Record<string, unknown> {
    metric: TopProductsMetric;
}

interface AggregatedProduct {
    variantId: string;
    name: string;
    quantity: number;
    revenue: number;
}

export function TopProductsWidget() {
    const { api: scopedApi, queryKey: scopeKey, placeholderData } = useInsightsWidgetScope();
    const { t } = useLingui();
    const { formatCurrency, formatNumber } = useLocalFormat();
    const { scope } = useScope();
    const { dateRange } = useWidgetFilters();
    const [config, setConfig] = useWidgetConfig<TopProductsWidgetConfig>();
    const metric = config.metric;

    // Revenue is only meaningful within a single currency, so orders are aggregated exclusively
    // over the currency of the scope; other-currency orders are excluded entirely.
    const { currencyCode, isLoading: isCurrencyLoading } = useOrdersCurrency();

    const { data, isPending, isError, refetch } = useQuery({
        queryKey: [INSIGHTS_WIDGET_QUERY_KEY, 'top-products-widget', dateRange, currencyCode, scopeKey],
        placeholderData,
        enabled: !isCurrencyLoading,
        queryFn: () =>
            scopedApi.query(topProductsOrdersQuery, {
                options: {
                    take: ORDER_SAMPLE_SIZE,
                    filter: {
                        active: { eq: false },
                        state: { notIn: ['Cancelled', 'Draft'] },
                        ...(currencyCode ? { currencyCode: { eq: currencyCode } } : {}),
                        ...eachPurchaseOnce(scope),
                        orderPlacedAt: {
                            between: {
                                start: dateRange.from.toISOString(),
                                end: dateRange.to.toISOString(),
                            },
                        },
                    },
                    sort: { orderPlacedAt: 'DESC' },
                },
            }),
    });

    const topProducts = useMemo<AggregatedProduct[]>(() => {
        const byVariant = new Map<string, AggregatedProduct>();
        for (const order of data?.orders.items ?? []) {
            for (const line of order.lines) {
                const variantId = line.productVariant.id;
                const existing = byVariant.get(variantId) ?? {
                    variantId,
                    name: line.productVariant.name,
                    quantity: 0,
                    revenue: 0,
                };
                existing.quantity += line.quantity;
                existing.revenue += line.linePriceWithTax;
                byVariant.set(variantId, existing);
            }
        }
        return Array.from(byVariant.values())
            .sort((a, b) => (metric === 'revenue' ? b.revenue - a.revenue : b.quantity - a.quantity))
            .slice(0, TOP_N);
    }, [data, metric]);

    return (
        <DashboardBaseWidget
            id={WIDGET_ID}
            title={t`Top Products`}
            description={
                currencyCode
                    ? t`Best sellers from the most recent ${ORDER_SAMPLE_SIZE} orders in ${currencyCode} for the selected period`
                    : t`Best sellers from the most recent ${ORDER_SAMPLE_SIZE} orders for the selected period`
            }
            actions={
                <SegmentedControl
                    value={metric}
                    onValueChange={value => setConfig({ metric: value as TopProductsMetric })}
                    aria-label={t`Ranked by`}
                >
                    <SegmentedControlItem value="quantity">
                        <Trans>Quantity</Trans>
                    </SegmentedControlItem>
                    <SegmentedControlItem value="revenue">
                        <Trans>Revenue</Trans>
                    </SegmentedControlItem>
                </SegmentedControl>
            }
        >
            {isPending ? (
                <ListRowsSkeleton rows={TOP_N} ranked trailingWidth="w-10" />
            ) : isError ? (
                <div className="flex h-full w-full items-center justify-center">
                    <ErrorState
                        title={<Trans>We couldn't load the top products</Trans>}
                        onRetry={() => refetch()}
                        retryLabel={t`Try again`}
                    />
                </div>
            ) : topProducts.length ? (
                <div role="list" className="-ms-(--card-ps) -me-(--card-px)">
                    {topProducts.map((product, index) => (
                        <ListRow key={product.variantId} role="listitem">
                            <ListRowLeading className="w-5 justify-end tabular-nums">
                                {index + 1}
                            </ListRowLeading>
                            <ListRowContent>
                                <ListRowLink
                                    render={
                                        <Link to="/product-variants/$id" params={{ id: product.variantId }} />
                                    }
                                >
                                    {product.name}
                                </ListRowLink>
                            </ListRowContent>
                            <ListRowTrailing>
                                {metric === 'revenue' && currencyCode
                                    ? formatCurrency(product.revenue, currencyCode)
                                    : formatNumber(product.quantity)}
                            </ListRowTrailing>
                            <ListRowChevron />
                        </ListRow>
                    ))}
                </div>
            ) : (
                <div className="flex h-full w-full items-center justify-center">
                    <EmptyState
                        illustration={null}
                        icon={<Package />}
                        title={<Trans>No sales for this period</Trans>}
                        description={<Trans>Try selecting a different date range.</Trans>}
                    />
                </div>
            )}
        </DashboardBaseWidget>
    );
}
