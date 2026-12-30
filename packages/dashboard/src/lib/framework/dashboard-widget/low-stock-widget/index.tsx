import { SegmentedControl, SegmentedControlItem } from '@/vdb/components/ui/segmented-control.js';
import { EmptyState, ErrorState } from '@/vdb/components/ui/state-views.js';
import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { INSIGHTS_WIDGET_QUERY_KEY } from '@/vdb/hooks/use-insights-refresh.js';
import { useInsightsWidgetScope } from '@/vdb/hooks/use-insights-widget-scope.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useWidgetConfig } from '@/vdb/hooks/use-widget-config.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
    ListRow,
    ListRowChevron,
    ListRowContent,
    ListRowLink,
    ListRowMeta,
    ListRowTrailing,
} from '@vendure-io/ui/components/molecules/list-row';
import { PackageCheck } from 'lucide-react';

import { DashboardBaseWidget } from '../base-widget.js';
import { ListRowsSkeleton } from '../widget-skeletons.js';

import { lowStockListingsQuery, lowStockVariantsQuery } from './low-stock-widget.graphql.js';
import { getSellerVariantStock } from './seller-stock.js';

const WIDGET_ID = 'low-stock-widget';
const MAX_ITEMS = 10;
// A variant is "low" when its saleable stock (stockOnHand - stockAllocated) is at or
// below the chosen threshold.
const THRESHOLD_OPTIONS = [5, 10, 20, 50] as const;
// The core API can't sort/filter productVariants by stockOnHand/stockAllocated (resolved at
// runtime from the StockLevel entity, not DB columns), so we fetch a bounded pool and compute
// the low-stock list client-side. The result is a SAMPLE — variants beyond this pool are never
// inspected — hence the description/empty state making the sampling explicit.
const CANDIDATE_POOL_SIZE = 100;

interface LowStockWidgetConfig extends Record<string, unknown> {
    threshold: number;
}

export function LowStockWidget() {
    const { api: scopedApi, queryKey: scopeKey, placeholderData } = useInsightsWidgetScope();
    const { t } = useLingui();
    const [config, setConfig] = useWidgetConfig<LowStockWidgetConfig>();
    const threshold = config.threshold;
    const { scope } = useScope();
    const isSellerScope = scope?.kind === 'SELLER';

    const { data, isPending, isError, refetch } = useQuery({
        queryKey: [INSIGHTS_WIDGET_QUERY_KEY, 'low-stock-widget', scopeKey],
        placeholderData,
        queryFn: async () => {
            const options = { take: CANDIDATE_POOL_SIZE };
            if (isSellerScope) {
                const { listings } = await scopedApi.query(lowStockListingsQuery, { options });
                return getSellerVariantStock(listings.items);
            }
            return (await scopedApi.query(lowStockVariantsQuery, { options })).productVariants.items;
        },
    });

    const variants = (data ?? [])
        .map(variant => ({ ...variant, saleable: variant.stockOnHand - variant.stockAllocated }))
        .filter(variant => variant.saleable <= threshold)
        .sort((a, b) => a.saleable - b.saleable)
        .slice(0, MAX_ITEMS);

    return (
        <DashboardBaseWidget
            id={WIDGET_ID}
            title={t`Low Stock`}
            description={t`Saleable stock at or below ${threshold}, from a sample of ${CANDIDATE_POOL_SIZE} variants`}
            actions={
                <SegmentedControl
                    value={String(threshold)}
                    onValueChange={value => setConfig({ threshold: Number(value) })}
                    aria-label={t`Stock threshold`}
                >
                    {THRESHOLD_OPTIONS.map(option => (
                        <SegmentedControlItem key={option} value={String(option)}>
                            {`≤ ${option}`}
                        </SegmentedControlItem>
                    ))}
                </SegmentedControl>
            }
        >
            {isPending ? (
                <ListRowsSkeleton rows={MAX_ITEMS} meta trailing="badge" trailingWidth="w-20" />
            ) : isError ? (
                <div className="flex h-full w-full items-center justify-center">
                    <ErrorState
                        title={<Trans>We couldn't load the stock levels</Trans>}
                        onRetry={() => refetch()}
                        retryLabel={t`Try again`}
                    />
                </div>
            ) : variants.length ? (
                <div role="list" className="-ms-(--card-ps) -me-(--card-px)">
                    {variants.map(({ saleable, ...variant }) => (
                        <ListRow key={variant.id} role="listitem">
                            <ListRowContent>
                                <ListRowLink
                                    render={<Link to="/product-variants/$id" params={{ id: variant.id }} />}
                                >
                                    {variant.name}
                                </ListRowLink>
                                <ListRowMeta>{variant.sku}</ListRowMeta>
                            </ListRowContent>
                            <ListRowTrailing>
                                <StatusBadge tone={saleable <= 0 ? 'critical' : 'warning'}>
                                    <Trans>{saleable} in stock</Trans>
                                </StatusBadge>
                            </ListRowTrailing>
                            <ListRowChevron />
                        </ListRow>
                    ))}
                </div>
            ) : (
                <div className="flex h-full w-full items-center justify-center">
                    <EmptyState
                        illustration={null}
                        icon={<PackageCheck />}
                        title={<Trans>No low stock in this sample</Trans>}
                        description={
                            <Trans>
                                None of the {CANDIDATE_POOL_SIZE} sampled variants are at or below {threshold}
                                . Others may still be low.
                            </Trans>
                        }
                    />
                </div>
            )}
        </DashboardBaseWidget>
    );
}
