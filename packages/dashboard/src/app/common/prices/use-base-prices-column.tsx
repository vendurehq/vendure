import type { ColumnDefWithMetaDependencies } from '@/vdb/components/shared/paginated-list-data-table.js';
import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { Trans } from '@lingui/react/macro';
import type { CellContext } from '@tanstack/react-table';
import { useMemo } from 'react';

import {
    type BasePriceSummary,
    type CurrencyBasePrices,
    getBasePriceOverview,
} from './base-price-summary.js';

type PricesRow = { basePriceSummaries?: BasePriceSummary[] | null };

/** More currencies than this do not fit the column, so it shows how many there are. */
const MAX_CURRENCIES = 2;

function PriceRange({ price }: Readonly<{ price: CurrencyBasePrices }>) {
    const { formatCurrency } = useLocalFormat();
    const { currencyCode, lowest, highest } = price;
    return (
        <bdi>
            {formatCurrency(lowest, currencyCode)}
            {highest === lowest ? null : <>–{formatCurrency(highest, currencyCode)}</>}
        </bdi>
    );
}

/** The base prices of a variant in every currency it is sold in, and the ones a Store lacks. */
function BasePricesCell({ row }: Readonly<CellContext<PricesRow, unknown>>) {
    const severalStores = useStoreCount() > 1;
    const { basePriceSummaries } = row.original;
    // The rows have no prices until the list has loaded with this column
    if (!basePriceSummaries) {
        return null;
    }
    const { prices, missing } = getBasePriceOverview(basePriceSummaries, { severalStores });
    const shown = prices.slice(0, MAX_CURRENCIES);
    const hiddenCount = prices.length - shown.length;
    if (prices.length === 0 && missing.length === 0) {
        return <span className="text-muted-foreground">—</span>;
    }
    return (
        <span className="flex flex-col gap-0.5">
            {shown.length > 0 && (
                // Two ranges do not fit on one line. A price wraps as a whole and is never cut. The dot
                // before each price is outside the box at the start of a line, so it shows only
                // between two prices on the same line.
                <span className="overflow-hidden whitespace-nowrap tabular-nums">
                    <span className="-ms-3 flex flex-wrap">
                        {shown.map(price => (
                            <span
                                key={price.currencyCode}
                                className="relative ps-3 before:absolute before:start-0 before:w-3 before:text-center before:text-muted-foreground before:content-['·']"
                            >
                                <PriceRange price={price} />
                            </span>
                        ))}
                        {hiddenCount > 0 && (
                            <span className="ps-3 text-muted-foreground">+{hiddenCount}</span>
                        )}
                    </span>
                </span>
            )}
            {missing.length > 0 && (
                <StatusBadge tone="warning" appearance="icon">
                    <Trans>Missing {missing.join(', ')}</Trans>
                </StatusBadge>
            )}
        </span>
    );
}

const basePricesColumn: ColumnDefWithMetaDependencies<any> = {
    enableSorting: false,
    enableColumnFilter: false,
    meta: { width: '14rem' },
    cell: BasePricesCell,
};

/**
 * Returns the column with the base prices of each variant, for a list of variants whose query
 * selects `basePriceSummaries`. It is for a list without a Store, where `price` has no value: see
 * `isWithoutListStore()`. In a list of one Store, `price` and `priceWithTax` have what it sells at.
 */
export function useBasePricesColumn({ isShown }: Readonly<{ isShown: boolean }>) {
    const severalStores = useStoreCount() > 1;
    return useMemo(() => {
        const column: ColumnDefWithMetaDependencies<any> = {
            ...basePricesColumn,
            // By the number of Stores and not by the rows, so that the next page has the same header
            header: () => (severalStores ? <Trans>Prices</Trans> : <Trans>Price</Trans>),
        };
        return {
            /** For `customizeColumns`. */
            customizeColumns: {
                basePriceSummaries: isShown ? column : { meta: { disabled: true } },
            },
            /** For `defaultVisibility`. */
            defaultVisibility: isShown ? { basePriceSummaries: true } : {},
        };
    }, [isShown, severalStores]);
}
