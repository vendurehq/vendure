import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans } from '@lingui/react/macro';

import { useVariantPriceLists } from '../../../_price-lists/hooks/use-variant-price-lists.js';

/**
 * The base prices of a variant in every currency, for a list without a Store picked: one amount
 * per currency, from the base lists or else the global default list.
 */
export function VariantPriceSummaryCell({ productVariantId }: Readonly<{ productVariantId: string }>) {
    const { formatCurrency } = useLocalFormat();
    const { entries, isLoading } = useVariantPriceLists(productVariantId);
    if (isLoading) {
        return <Skeleton className="h-[1lh] w-32" />;
    }
    const byCurrency = new Map<string, number>();
    for (const entry of entries) {
        const list = entry.priceList;
        if (!list || entry.type !== 'FIXED_PRICE' || entry.minQuantity !== 1 || entry.price == null) {
            continue;
        }
        // A base list wins over a global default list of the same currency
        if (list.isBase || !byCurrency.has(list.currencyCode)) {
            byCurrency.set(list.currencyCode, entry.price);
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
            {amounts.map(([currency, price]) => (
                <span key={currency}>{formatCurrency(price, currency)}</span>
            ))}
        </span>
    );
}
