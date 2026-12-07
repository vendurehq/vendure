import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';

import { useVariantPriceLists } from '../../_price-lists/hooks/use-variant-price-lists.js';

export interface VariantPriceListsProps {
    productVariantId: string;
}

/**
 * The prices of a variant in every price list the administrator reads, so that they can be
 * compared across currencies and Markets: one row per entry, base lists first, each linking to
 * its list.
 *
 * Placeholder UI: the data comes from `useVariantPriceLists`, so a redesign only replaces this
 * file.
 */
export function VariantPriceLists({ productVariantId }: Readonly<VariantPriceListsProps>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    const { entries, totalItems, isLoading } = useVariantPriceLists(productVariantId);

    if (isLoading) {
        return null;
    }
    if (!entries.length) {
        return (
            <p className="text-sm text-muted-foreground">
                <Trans>This variant has no prices in any price list.</Trans>
            </p>
        );
    }
    return (
        <div data-testid="variant-price-lists">
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>
                            <Trans>Price list</Trans>
                        </TableHead>
                        <TableHead>
                            <Trans>Currency</Trans>
                        </TableHead>
                        <TableHead>
                            <Trans>Markets</Trans>
                        </TableHead>
                        <TableHead>
                            <Trans>Price</Trans>
                        </TableHead>
                        <TableHead>
                            <Trans>Minimum quantity</Trans>
                        </TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {entries.map(entry => (
                        <TableRow key={entry.id}>
                            <TableCell>
                                {entry.priceList ? (
                                    <Button
                                        variant="ghost"
                                        render={
                                            <Link to="/price-lists/$id" params={{ id: entry.priceList.id }} />
                                        }
                                    >
                                        {entry.priceList.name}
                                    </Button>
                                ) : null}
                                {entry.priceList?.isBase ? (
                                    <Badge variant="outline">
                                        <Trans>Base</Trans>
                                    </Badge>
                                ) : null}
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
