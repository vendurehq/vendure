import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { useRememberedListTotal } from '@vendure-io/ui/components/molecules/data-table/data-table';

import { useVariantPriceLists } from '../../_price-lists/hooks/use-variant-price-lists.js';

export interface VariantPriceListsProps {
    productVariantId: string;
}

/**
 * The prices of a variant in every price list the administrator reads, so that they can be
 * compared across currencies and Markets: one row per entry, base lists first, each linking to
 * its list.
 */
export function VariantPriceLists({ productVariantId }: Readonly<VariantPriceListsProps>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    const { entries, totalItems, isLoading } = useVariantPriceLists(productVariantId);
    // The rows of the last load: while loading, as many skeleton rows keep the card's height
    const rememberedRows = useRememberedListTotal(
        `variant-price-lists:${productVariantId}`,
        isLoading ? null : entries.length,
    );

    if (isLoading && rememberedRows === 0) {
        return <Skeleton className="h-[1lh] w-64 text-sm" />;
    }
    if (!isLoading && !entries.length) {
        return (
            <p className="text-sm text-muted-foreground">
                <Trans>This variant has no prices in any price list.</Trans>
            </p>
        );
    }
    return (
        <div data-testid="variant-price-lists" aria-busy={isLoading || undefined}>
            {/* Fixed widths on all but the first column, so the columns keep their place when the
                rows replace the skeleton. Not `table-fixed`: with it the row's edge cells take a share
                of the width and push the first column into the second. */}
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>
                            <Trans>Price list</Trans>
                        </TableHead>
                        <TableHead className="w-24">
                            <Trans>Currency</Trans>
                        </TableHead>
                        <TableHead className="w-40">
                            <Trans>Markets</Trans>
                        </TableHead>
                        <TableHead className="w-32">
                            <Trans>Price</Trans>
                        </TableHead>
                        <TableHead className="w-36">
                            <Trans>Minimum quantity</Trans>
                        </TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {isLoading &&
                        Array.from({ length: rememberedRows ?? 1 }, (_, index) => (
                            <TableRow key={index}>
                                <TableCell>
                                    {/* As high as the link button of a loaded row */}
                                    <Skeleton className="h-8.5 w-40" />
                                </TableCell>
                                {Array.from({ length: 4 }, (_, cell) => (
                                    <TableCell key={cell}>
                                        <Skeleton className="h-[1lh] w-12" />
                                    </TableCell>
                                ))}
                            </TableRow>
                        ))}
                    {entries.map(entry => (
                        <TableRow key={entry.id}>
                            {/* max-w-0 lets a long name shrink to its column and end in an ellipsis */}
                            <TableCell className="max-w-0" data-content-inset-cell="">
                                <div className="flex min-w-0 items-center gap-2">
                                    {entry.priceList ? (
                                        <Button
                                            variant="ghost"
                                            className="min-w-0 shrink"
                                            title={entry.priceList.name}
                                            render={
                                                <Link
                                                    to="/price-lists/$id"
                                                    params={{ id: entry.priceList.id }}
                                                />
                                            }
                                        >
                                            <span className="truncate">{entry.priceList.name}</span>
                                        </Button>
                                    ) : null}
                                    {entry.priceList?.isBase ? (
                                        <Badge variant="outline" className="shrink-0">
                                            <Trans>Base</Trans>
                                        </Badge>
                                    ) : null}
                                </div>
                            </TableCell>
                            <TableCell>{entry.priceList?.currencyCode}</TableCell>
                            <TableCell>
                                {entry.marketCodes.length ? entry.marketCodes.join(', ') : t`Every Market`}
                            </TableCell>
                            <TableCell>
                                {entry.type === 'FIXED_PRICE'
                                    ? formatCurrency(entry.price ?? 0, entry.priceList?.currencyCode ?? '')
                                    : t`${entry.percentage}% off`}
                            </TableCell>
                            <TableCell>{entry.minQuantity}</TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
            {totalItems > entries.length ? (
                <p className="text-sm text-muted-foreground mt-2">
                    <Trans>
                        Showing {entries.length} of {totalItems} prices.
                    </Trans>
                </p>
            ) : null}
        </div>
    );
}
