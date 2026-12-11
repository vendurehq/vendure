import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans } from '@lingui/react/macro';

import { MarketPrice, useVariantPrices } from './use-variant-prices.js';

/**
 * The base prices of a variant, one per currency, the same for every administrator: the
 * lowest base price of the currency's Markets, and how many other base prices that currency has.
 */
export function VariantPriceSummaryCell({ productVariantId }: Readonly<{ productVariantId: string }>) {
    const { isLoading, markets } = useVariantPrices(productVariantId);
    if (isLoading) {
        return <Skeleton className="h-[1lh] w-32" />;
    }
    return <BasePriceSummary markets={markets} />;
}

export function BasePriceSummary({ markets }: Readonly<{ markets: MarketPrice[] }>) {
    const { formatCurrency } = useLocalFormat();
    const byCurrency = new Map<string, Set<number>>();
    for (const row of markets) {
        const amount = row.entry?.price ?? row.inherited?.amount;
        if (amount != null) {
            const amounts = byCurrency.get(row.market.currencyCode) ?? new Set<number>();
            amounts.add(amount);
            byCurrency.set(row.market.currencyCode, amounts);
        }
    }
    if (!byCurrency.size) {
        return (
            <span className="text-muted-foreground">
                <Trans>No price</Trans>
            </span>
        );
    }
    const amounts = [...byCurrency.entries()].sort(([a], [b]) => a.localeCompare(b));
    return (
        <span className="grid grid-cols-[repeat(3,max-content)] gap-x-4 gap-y-0.5 tabular-nums">
            {amounts.map(([currency, prices]) => {
                const others = prices.size - 1;
                return (
                    <span key={currency} className="whitespace-nowrap">
                        {formatCurrency(Math.min(...prices), currency)}
                        {others > 0 && <span className="text-muted-foreground"> +{others}</span>}
                    </span>
                );
            })}
        </span>
    );
}
