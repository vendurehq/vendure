import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { formatStoreLabel } from '@/vdb/utils/store-listings.js';
import { Trans, useLingui } from '@lingui/react/macro';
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
import { MarketInfo, VariantPriceRow } from './use-variant-prices.js';

/**
 * Option B: grouped by Store, then Market. Each Market lists the price lists which reach it, so
 * the admin reads what a buyer there can pay. A list which reaches several Markets shows under
 * each of them, with the other Markets named.
 */
export function VariantPricesByMarket({ prices }: Readonly<{ prices: VariantPricesApi }>) {
    const { t } = useLingui();
    const { model } = prices;
    const [adding, setAdding] = useState<string | null>(null);
    const marketLabel = (market: MarketInfo) => formatStoreLabel(market.code, t`Default channel`);
    return (
        <div className="grid gap-8" data-testid="variant-prices-by-market">
            {model.stores.map(store => {
                const storeMarkets = model.markets.filter(m => m.storeId === store.id);
                return (
                    <section key={store.id} className="grid gap-2">
                        <h3 className="text-style-section-title">
                            {formatStoreLabel(store.code, t`Default channel`)}
                        </h3>
                        <Table>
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
                                    <TableHead className="w-48 text-right">
                                        <Trans>Price</Trans>
                                    </TableHead>
                                    <TableHead className="w-10" />
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {storeMarkets.map(market => {
                                    const rows = model.rows.filter(row =>
                                        row.markets.some(m => m.id === market.id),
                                    );
                                    return (
                                        <Fragment key={market.id}>
                                            <TableRow className="hover:bg-transparent">
                                                <TableCell colSpan={5} className="pt-5">
                                                    <span className="font-medium">{marketLabel(market)}</span>{' '}
                                                    <span className="text-xs text-muted-foreground">
                                                        {market.currencyCode} ·{' '}
                                                        {market.pricesIncludeTax ? (
                                                            <Trans>prices include tax</Trans>
                                                        ) : (
                                                            <Trans>prices exclude tax</Trans>
                                                        )}
                                                    </span>
                                                </TableCell>
                                            </TableRow>
                                            {rows.map(row => {
                                                const key = `${market.id}:${row.list.id}`;
                                                return (
                                                    <MarketListRows
                                                        key={key}
                                                        row={row}
                                                        market={market}
                                                        prices={prices}
                                                        adding={adding === key}
                                                        setAdding={open => setAdding(open ? key : null)}
                                                        marketLabel={marketLabel}
                                                    />
                                                );
                                            })}
                                        </Fragment>
                                    );
                                })}
                            </TableBody>
                        </Table>
                    </section>
                );
            })}
        </div>
    );
}

function MarketListRows({
    row,
    market,
    prices,
    adding,
    setAdding,
    marketLabel,
}: Readonly<{
    row: VariantPriceRow;
    market: MarketInfo;
    prices: VariantPricesApi;
    adding: boolean;
    setAdding: (open: boolean) => void;
    marketLabel: (market: MarketInfo) => string;
}>) {
    const { t } = useLingui();
    const labels = useRowLabels();
    const others = row.markets.filter(m => m.id !== market.id);
    const listCell = (
        <TableCell className="max-w-0">
            <div className="flex min-w-0 items-center gap-2">
                <Link
                    to="/price-lists/$id"
                    params={{ id: row.list.id }}
                    className="truncate hover:text-primary"
                >
                    {row.list.name}
                </Link>
                {row.list.isBase && (
                    <Badge variant="outline" className="shrink-0">
                        <Trans>Base</Trans>
                    </Badge>
                )}
                {!row.store && (
                    <Badge variant="outline" className="shrink-0">
                        <Trans>All Stores</Trans>
                    </Badge>
                )}
            </div>
            {others.length > 0 && (
                <p className="truncate text-xs text-muted-foreground">
                    {t`Also in ${others.map(marketLabel).join(', ')}`}
                </p>
            )}
        </TableCell>
    );
    const formRow = adding && (
        <TableRow className="hover:bg-transparent">
            <TableCell colSpan={5}>
                <div className="flex justify-end">
                    <AddTierForm
                        row={row}
                        prices={prices}
                        firstPrice={!row.tiers.length}
                        onDone={() => setAdding(false)}
                    />
                </div>
            </TableCell>
        </TableRow>
    );
    if (!row.tiers.length) {
        return (
            <>
                <TableRow>
                    {listCell}
                    <TableCell className="text-muted-foreground">{labels.audience(row)}</TableCell>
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
                {formRow}
            </>
        );
    }
    return (
        <>
            {row.tiers.map((tier, index) => (
                <TableRow key={tier.entry?.id ?? `rule-${tier.minQuantity}`}>
                    {index === 0 ? listCell : <TableCell />}
                    <TableCell className="text-muted-foreground">
                        {index === 0 ? labels.audience(row) : null}
                    </TableCell>
                    <TableCell className="text-muted-foreground tabular-nums">{tier.minQuantity}+</TableCell>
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
            {formRow}
        </>
    );
}
