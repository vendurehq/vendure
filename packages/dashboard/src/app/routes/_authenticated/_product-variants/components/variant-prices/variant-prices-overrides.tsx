import { Button } from '@/vdb/components/ui/button.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { ReactNode, useState } from 'react';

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
 * Option C: per currency, the base prices first (each Store's base list, and the global default
 * which a Store without its own base price falls back to), then the lists which override them.
 * A list without a price for the variant is not a row: "Add override" offers it.
 */
export function VariantPricesOverrides({ prices }: Readonly<{ prices: VariantPricesApi }>) {
    const { t } = useLingui();
    const labels = useRowLabels();
    const { model } = prices;
    const [adding, setAdding] = useState<string | null>(null);
    const isBaseRow = (row: VariantPriceRow) =>
        row.list.isBase || (!row.store && row.list.targets.every(target => target.type === 'public'));
    return (
        <div className="grid gap-8" data-testid="variant-prices-overrides">
            {model.currencies.map(currency => {
                const rows = model.rows.filter(row => row.list.currencyCode === currency);
                const bases = rows.filter(isBaseRow);
                const others = rows.filter(row => !isBaseRow(row));
                const overrides = others.filter(row => row.tiers.length || adding === row.list.id);
                const missing = others.filter(row => !row.tiers.length && adding !== row.list.id);
                return (
                    <section key={currency} className="grid gap-4">
                        <h3 className="text-style-section-title">{currency}</h3>
                        <Group title={<Trans>Base price</Trans>}>
                            {bases.map(row => (
                                <PriceRow
                                    key={row.list.id}
                                    row={row}
                                    prices={prices}
                                    title={row.store ? labels.owner(row) : t`All Stores (default)`}
                                    summary={labels.markets(row)}
                                    emptyLabel={<Trans>Set base price</Trans>}
                                    adding={adding === row.list.id}
                                    setAdding={open => setAdding(open ? row.list.id : null)}
                                />
                            ))}
                        </Group>
                        <Group
                            title={<Trans>Overrides</Trans>}
                            action={
                                missing.length > 0 && (
                                    <DropdownMenu>
                                        <DropdownMenuTrigger
                                            render={
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="sm"
                                                    className="-mr-2"
                                                />
                                            }
                                        >
                                            <Plus />
                                            <Trans>Add override</Trans>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="end">
                                            {missing.map(row => (
                                                <DropdownMenuItem
                                                    key={row.list.id}
                                                    onClick={() => setAdding(row.list.id)}
                                                >
                                                    {row.list.name}
                                                </DropdownMenuItem>
                                            ))}
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                )
                            }
                        >
                            {overrides.length === 0 ? (
                                <p className="py-2.5 text-sm text-muted-foreground">
                                    <Trans>Every buyer pays the base price in {currency}.</Trans>
                                </p>
                            ) : (
                                overrides.map(row => (
                                    <PriceRow
                                        key={row.list.id}
                                        row={row}
                                        prices={prices}
                                        title={
                                            <Link
                                                to="/price-lists/$id"
                                                params={{ id: row.list.id }}
                                                className="hover:text-primary"
                                            >
                                                {row.list.name}
                                            </Link>
                                        }
                                        summary={[
                                            labels.where(row),
                                            labels.audience(row),
                                            t`priority ${row.list.priority}`,
                                        ].join(' · ')}
                                        adding={adding === row.list.id}
                                        setAdding={open => setAdding(open ? row.list.id : null)}
                                    />
                                ))
                            )}
                        </Group>
                    </section>
                );
            })}
        </div>
    );
}

function Group({
    title,
    action,
    children,
}: Readonly<{ title: ReactNode; action?: ReactNode; children: ReactNode }>) {
    return (
        <div className="grid">
            <div className="flex h-8 items-center justify-between">
                <p className="text-xs font-medium text-muted-foreground">{title}</p>
                {action}
            </div>
            <div className="divide-y divide-border border-y border-border">{children}</div>
        </div>
    );
}

function PriceRow({
    row,
    prices,
    title,
    summary,
    emptyLabel,
    adding,
    setAdding,
}: Readonly<{
    row: VariantPriceRow;
    prices: VariantPricesApi;
    title: ReactNode;
    summary: string;
    emptyLabel?: ReactNode;
    adding: boolean;
    setAdding: (open: boolean) => void;
}>) {
    return (
        <div className="grid gap-2 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div className="min-w-0">
                <div className="truncate text-sm font-medium">{title}</div>
                <p className="truncate text-xs text-muted-foreground">{summary}</p>
            </div>
            <div className="grid justify-items-end gap-0.5">
                {row.tiers.map(tier => (
                    <div
                        key={tier.entry?.id ?? `rule-${tier.minQuantity}`}
                        className="flex items-center gap-2"
                    >
                        {tier.minQuantity > 1 && (
                            <span className="text-sm text-muted-foreground tabular-nums">
                                <Trans>From {tier.minQuantity}</Trans>
                            </span>
                        )}
                        <div className="flex flex-col items-end">
                            <TierEditor row={row} tier={tier} prices={prices} />
                            <DerivedNote row={row} tier={tier} />
                        </div>
                        <TierMenu row={row} tier={tier} prices={prices} onAddTier={() => setAdding(true)} />
                    </div>
                ))}
                {!row.tiers.length && !adding && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="-mr-2"
                        onClick={() => setAdding(true)}
                    >
                        <Plus />
                        {emptyLabel ?? <Trans>Add price</Trans>}
                    </Button>
                )}
            </div>
            {adding && (
                <div className="flex justify-end sm:col-span-2">
                    <AddTierForm
                        row={row}
                        prices={prices}
                        firstPrice={!row.tiers.length}
                        onDone={() => setAdding(false)}
                    />
                </div>
            )}
        </div>
    );
}
