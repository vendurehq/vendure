import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans } from '@lingui/react/macro';

import { useVariantPrices } from './use-variant-prices.js';

/**
 * The base price of a variant in each currency, for a list without a Store picked: a Store's base
 * list, else the public global list. When Stores differ in one currency, the lowest is shown with
 * the number of other base prices.
 */
export function VariantPriceSummaryCell({ productVariantId }: Readonly<{ productVariantId: string }>) {
    const { formatCurrency } = useLocalFormat();
    const { model, isLoading } = useVariantPrices(productVariantId);
    if (isLoading) {
        return <Skeleton className="h-[1lh] w-32" />;
    }
    const byCurrency = new Map<string, number[]>();
    for (const row of model.rows) {
        const isPublicGlobal = !row.store && row.list.targets.every(target => target.type === 'public');
        const first = row.tiers.find(tier => tier.minQuantity === 1 && tier.kind === 'fixed');
        if ((row.list.isBase || isPublicGlobal) && first?.amount != null) {
            byCurrency.set(row.list.currencyCode, [
                ...(byCurrency.get(row.list.currencyCode) ?? []),
                first.amount,
            ]);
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
        <span className="grid tabular-nums">
            {amounts.map(([currency, prices]) => {
                const others = new Set(prices).size - 1;
                return (
                    <span key={currency}>
                        {formatCurrency(Math.min(...prices), currency)}
                        {others > 0 && <span className="text-muted-foreground"> +{others}</span>}
                    </span>
                );
            })}
        </span>
    );
}
