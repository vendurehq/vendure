import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { Fragment, useState } from 'react';

import {
    AddTierForm,
    DerivedNote,
    TierEditor,
    TierMenu,
    useRowLabels,
    VariantPricesApi,
} from './price-parts.js';
import { VariantPriceRow } from './use-variant-prices.js';

/**
 * Option A: one table with every price list, one row per list and tier, grouped by currency. A
 * list without a price for the variant shows "Add price" in place of the amount.
 */
export function VariantPricesTable({ prices }: Readonly<{ prices: VariantPricesApi }>) {
    const { model } = prices;
    const [adding, setAdding] = useState<string | null>(null);
    return (
        <Table data-testid="variant-prices-table">
            <TableHeader>
                <TableRow>
                    <TableHead>
                        <Trans>Price list</Trans>
                    </TableHead>
                    <TableHead className="w-32">
                        <Trans>For</Trans>
                    </TableHead>
                    <TableHead className="w-24">
                        <Trans>Quantity</Trans>
                    </TableHead>
                    <TableHead className="w-40 text-right">
                        <Trans>Price</Trans>
                    </TableHead>
                    <TableHead className="w-10" />
                </TableRow>
            </TableHeader>
            <TableBody>
                {model.currencies.map(currency => (
                    <Fragment key={currency}>
                        <TableRow className="hover:bg-transparent">
                            <TableCell colSpan={5} className="pt-5 text-xs font-medium text-muted-foreground">
                                {currency}
                            </TableCell>
                        </TableRow>
                        {model.rows
                            .filter(row => row.list.currencyCode === currency)
                            .map(row => (
                                <ListRows
                                    key={row.list.id}
                                    row={row}
                                    prices={prices}
                                    adding={adding === row.list.id}
                                    setAdding={open => setAdding(open ? row.list.id : null)}
                                />
                            ))}
                    </Fragment>
                ))}
            </TableBody>
        </Table>
    );
}

function ListRows({
    row,
    prices,
    adding,
    setAdding,
}: Readonly<{
    row: VariantPriceRow;
    prices: VariantPricesApi;
    adding: boolean;
    setAdding: (open: boolean) => void;
}>) {
    const labels = useRowLabels();
    const listCells = (
        <>
            <TableCell className="max-w-0">
                <div className="flex min-w-0 items-center gap-2">
                    <Link
                        to="/price-lists/$id"
                        params={{ id: row.list.id }}
                        className="truncate font-medium hover:text-primary"
                    >
                        {row.list.name}
                    </Link>
                    {row.list.isBase && (
                        <Badge variant="outline" className="shrink-0">
                            <Trans>Base</Trans>
                        </Badge>
                    )}
                </div>
                <p className="truncate text-xs text-muted-foreground">{labels.where(row)}</p>
            </TableCell>
            <TableCell className="text-muted-foreground">{labels.audience(row)}</TableCell>
        </>
    );
    const emptyListCells = <TableCell colSpan={2} />;
    if (!row.tiers.length) {
        return (
            <>
                <TableRow>
                    {listCells}
                    <TableCell />
                    <TableCell className="text-right">
                        {!adding && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="-mr-2"
                                onClick={() => setAdding(true)}
                            >
                                <Plus />
                                <Trans>Add price</Trans>
                            </Button>
                        )}
                    </TableCell>
                    <TableCell />
                </TableRow>
                {adding && (
                    <TableRow className="hover:bg-transparent">
                        <TableCell colSpan={5}>
                            <div className="flex justify-end">
                                <AddTierForm
                                    row={row}
                                    prices={prices}
                                    firstPrice
                                    onDone={() => setAdding(false)}
                                />
                            </div>
                        </TableCell>
                    </TableRow>
                )}
            </>
        );
    }
    return (
        <>
            {row.tiers.map((tier, index) => (
                <TableRow key={tier.entry?.id ?? `rule-${tier.minQuantity}`}>
                    {index === 0 ? listCells : emptyListCells}
                    <TableCell>
                        <span className="text-muted-foreground tabular-nums">{tier.minQuantity}+</span>
                    </TableCell>
                    <TableCell className="text-right">
                        <div className="flex flex-col items-end">
                            <TierEditor row={row} tier={tier} prices={prices} />
                            <DerivedNote row={row} tier={tier} />
                        </div>
                    </TableCell>
                    <TableCell>
                        <TierMenu row={row} tier={tier} prices={prices} onAddTier={() => setAdding(true)} />
                    </TableCell>
                </TableRow>
            ))}
            {adding && (
                <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={5}>
                        <div className="flex justify-end">
                            <AddTierForm row={row} prices={prices} onDone={() => setAdding(false)} />
                        </div>
                    </TableCell>
                </TableRow>
            )}
        </>
    );
}
