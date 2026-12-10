import { MoneyInput } from '@/vdb/components/data-input/money-input.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import { Input } from '@/vdb/components/ui/input.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { formatStoreLabel } from '@/vdb/utils/store-listings.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Ellipsis, Plus } from 'lucide-react';
import { KeyboardEvent, ReactNode, useState } from 'react';
import { toast } from 'sonner';

import { PriceTier, useVariantPrices, VariantPriceRow } from './use-variant-prices.js';

export type VariantPricesApi = ReturnType<typeof useVariantPrices>;

/** MoneyInput outside a form field: it takes the field props of a controlled input. */
function PriceInput({
    value,
    onChange,
    currency,
    autoFocus,
}: Readonly<{ value: number; onChange: (value: number) => void; currency: string; autoFocus?: boolean }>) {
    return (
        <div ref={node => (autoFocus ? node?.querySelector('input')?.focus() : undefined)}>
            <MoneyInput
                name="price"
                value={value}
                onChange={onChange}
                onBlur={() => undefined}
                ref={() => undefined}
                currency={currency}
            />
        </div>
    );
}

/** The block sits inside the page's form: Enter in an inline editor must not submit the page. */
function onEditorKey(event: KeyboardEvent, save: () => void, cancel: () => void) {
    if (event.key === 'Enter') {
        event.preventDefault();
        save();
    } else if (event.key === 'Escape') {
        event.preventDefault();
        cancel();
    }
}

/** Labels which say where a list's prices apply, so that no value depends on a sidebar pick. */
export function useRowLabels() {
    const { t } = useLingui();
    const owner = (row: VariantPriceRow) =>
        row.store ? formatStoreLabel(row.store.code, t`Default channel`) : t`All Stores`;
    // The codes of the Markets the list reaches. A list which names none reaches every Market of
    // its currency, also those added later.
    const markets = (row: VariantPriceRow) => {
        if (!row.markets.length) {
            return t`No ${row.list.currencyCode} Market`;
        }
        return row.markets.map(m => formatStoreLabel(m.code, t`Default channel`)).join(', ');
    };
    const audience = (row: VariantPriceRow) => {
        const types = row.list.targets.map(target => target.type);
        if (!types.length || types.every(type => type === 'public')) {
            return t`Everyone`;
        }
        if (types.includes('customerGroup')) {
            return t`Customer group`;
        }
        if (types.includes('customer')) {
            return t`Customers`;
        }
        return t`Sales channel`;
    };
    // The Store and the Markets, without repeating a Store whose only Market has its code.
    const where = (row: VariantPriceRow) => {
        const ownerLabel = owner(row);
        const marketsLabel = markets(row);
        return marketsLabel === ownerLabel ? ownerLabel : `${ownerLabel} · ${marketsLabel}`;
    };
    return { owner, markets, audience, where };
}

/** The amount of a tier, or the way it is derived when it has none of its own. */
export function TierValue({ row, tier }: Readonly<{ row: VariantPriceRow; tier: PriceTier }>) {
    const { formatCurrency } = useLocalFormat();
    const currency = row.list.currencyCode;
    if (tier.kind === 'fixed') {
        return <span className="tabular-nums">{formatCurrency(tier.amount ?? 0, currency)}</span>;
    }
    return (
        <span className="tabular-nums">
            {tier.amount != null ? formatCurrency(tier.amount, currency) : '—'}
        </span>
    );
}

/** One muted line under a derived price: what it is derived from. */
export function DerivedNote({ row, tier }: Readonly<{ row: VariantPriceRow; tier: PriceTier }>) {
    const { formatCurrency } = useLocalFormat();
    if (tier.kind === 'fixed' || tier.percentage == null) {
        return null;
    }
    const pct = Math.abs(tier.percentage);
    if (!row.base) {
        return (
            <span className="text-xs text-muted-foreground">
                <Trans>{pct}% off a base price this variant doesn't have</Trans>
            </span>
        );
    }
    const base = formatCurrency(row.base.amount, row.list.currencyCode);
    // Named only when the base is not the owner's own base list, such as a global price.
    const from = row.base.list.isBase ? '' : ` (${row.base.list.name})`;
    if (tier.kind === 'adjustment') {
        return (
            <span className="text-xs text-muted-foreground">
                {tier.percentage >= 0 ? (
                    <Trans>
                        List rule: {pct}% off base {base}
                        {from}
                    </Trans>
                ) : (
                    <Trans>
                        List rule: {pct}% above base {base}
                        {from}
                    </Trans>
                )}
            </span>
        );
    }
    return (
        <span className="text-xs text-muted-foreground">
            <Trans>
                {pct}% off base {base}
                {from}
            </Trans>
        </span>
    );
}

/**
 * A price which turns into an input on click. Saving writes the one entry; the rest of the page
 * keeps its own Save.
 */
export function InlinePrice({
    row,
    tier,
    prices,
    align = 'end',
}: Readonly<{ row: VariantPriceRow; tier: PriceTier; prices: VariantPricesApi; align?: 'start' | 'end' }>) {
    const { t } = useLingui();
    const [draft, setDraft] = useState<number | null>(null);
    const editing = draft !== null;
    const save = () => {
        if (draft === null) return;
        prices.upsert.mutate(
            { priceListId: row.list.id, minQuantity: tier.minQuantity, type: 'FIXED_PRICE', price: draft },
            {
                onSuccess: () => {
                    setDraft(null);
                    toast.success(t`Saved the price in ${row.list.name}`);
                },
                onError: error => toast.error(t`Could not save the price`, { description: error.message }),
            },
        );
    };
    if (editing) {
        return (
            <div
                className="flex items-center gap-1 justify-end"
                onKeyDown={event => onEditorKey(event, save, () => setDraft(null))}
            >
                <div className="w-36">
                    <PriceInput
                        value={draft}
                        onChange={setDraft}
                        currency={row.list.currencyCode}
                        autoFocus
                    />
                </div>
                <Button type="button" size="sm" onClick={save} disabled={prices.upsert.isPending}>
                    <Trans>Save</Trans>
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>
                    <Trans>Cancel</Trans>
                </Button>
            </div>
        );
    }
    const startValue = tier.amount ?? row.base?.amount ?? 0;
    return (
        <Button
            type="button"
            variant="ghost"
            size="sm"
            className={align === 'end' ? '-mr-2' : '-ml-2'}
            aria-label={t`Edit the price in ${row.list.name} from ${tier.minQuantity}`}
            onClick={() => setDraft(startValue)}
        >
            <TierValue row={row} tier={tier} />
        </Button>
    );
}

/** Adds an entry to a list: the first price, or a tier from a quantity on. */
export function AddTierForm({
    row,
    prices,
    firstPrice,
    onDone,
}: Readonly<{ row: VariantPriceRow; prices: VariantPricesApi; firstPrice?: boolean; onDone: () => void }>) {
    const { t } = useLingui();
    const lastTier = row.tiers.at(-1);
    const [minQuantity, setMinQuantity] = useState(
        firstPrice ? 1 : Math.max(2, (lastTier?.minQuantity ?? 1) * 10),
    );
    const [price, setPrice] = useState<number>(lastTier?.amount ?? row.base?.amount ?? 0);
    const taken = row.tiers.some(tier => tier.entry && tier.minQuantity === minQuantity);
    const save = () => {
        if (taken || minQuantity < 1) return;
        prices.upsert.mutate(
            { priceListId: row.list.id, minQuantity, type: 'FIXED_PRICE', price },
            {
                onSuccess: () => {
                    toast.success(t`Added a price to ${row.list.name}`);
                    onDone();
                },
                onError: error => toast.error(t`Could not add the price`, { description: error.message }),
            },
        );
    };
    return (
        <div className="flex flex-wrap items-end gap-2" onKeyDown={event => onEditorKey(event, save, onDone)}>
            {!firstPrice && (
                <label className="grid gap-1 text-xs text-muted-foreground">
                    <Trans>From quantity</Trans>
                    <Input
                        type="number"
                        min={2}
                        className="w-24"
                        value={minQuantity}
                        aria-invalid={taken || undefined}
                        onChange={event => setMinQuantity(Number(event.target.value))}
                        autoFocus
                    />
                </label>
            )}
            <label className="grid gap-1 text-xs text-muted-foreground">
                <Trans>Price</Trans>
                <div className="w-36">
                    <PriceInput
                        value={price}
                        onChange={setPrice}
                        currency={row.list.currencyCode}
                        autoFocus={firstPrice}
                    />
                </div>
            </label>
            <Button type="button" size="sm" onClick={save} disabled={taken || prices.upsert.isPending}>
                {firstPrice ? <Trans>Add price</Trans> : <Trans>Add tier</Trans>}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={onDone}>
                <Trans>Cancel</Trans>
            </Button>
            {taken && (
                <p className="basis-full text-xs text-destructive-text">
                    <Trans>This list already has a price from {minQuantity}.</Trans>
                </p>
            )}
        </div>
    );
}

/** The row's overflow menu: add a tier, switch a tier between fixed and percentage, remove it. */
export function TierMenu({
    row,
    tier,
    prices,
    onAddTier,
}: Readonly<{ row: VariantPriceRow; tier: PriceTier; prices: VariantPricesApi; onAddTier: () => void }>) {
    const { t } = useLingui();
    const entry = tier.entry;
    const toPercentage = () =>
        prices.upsert.mutate(
            {
                priceListId: row.list.id,
                minQuantity: tier.minQuantity,
                type: 'PERCENTAGE_DISCOUNT',
                percentage: 10,
            },
            { onError: error => toast.error(t`Could not change the price`, { description: error.message }) },
        );
    const toFixed = () =>
        prices.upsert.mutate(
            {
                priceListId: row.list.id,
                minQuantity: tier.minQuantity,
                type: 'FIXED_PRICE',
                price: tier.amount ?? row.base?.amount ?? 0,
            },
            { onError: error => toast.error(t`Could not change the price`, { description: error.message }) },
        );
    const remove = () =>
        entry &&
        prices.remove.mutate(
            { priceListId: row.list.id, entryId: entry.id },
            {
                onSuccess: () => toast.success(t`Removed the price from ${row.list.name}`),
                onError: error => toast.error(t`Could not remove the price`, { description: error.message }),
            },
        );
    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t`Actions for ${row.list.name} from ${tier.minQuantity}`}
                    />
                }
            >
                <Ellipsis />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={onAddTier}>
                    <Plus />
                    <Trans>Add quantity tier</Trans>
                </DropdownMenuItem>
                {entry && !row.list.isBase && tier.kind === 'fixed' && (
                    <DropdownMenuItem onClick={toPercentage}>
                        <Trans>Use a percentage off the base price</Trans>
                    </DropdownMenuItem>
                )}
                {entry && tier.kind === 'percentage' && (
                    <DropdownMenuItem onClick={toFixed}>
                        <Trans>Use a fixed price</Trans>
                    </DropdownMenuItem>
                )}
                {entry && (
                    <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onClick={remove}>
                            {tier.minQuantity > 1 ? (
                                <Trans>Remove this tier</Trans>
                            ) : (
                                <Trans>Remove price</Trans>
                            )}
                        </DropdownMenuItem>
                    </>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** Edits the percentage of a percentage entry in place. */
export function InlinePercentage({
    row,
    tier,
    prices,
}: Readonly<{ row: VariantPriceRow; tier: PriceTier; prices: VariantPricesApi }>) {
    const { t } = useLingui();
    const [draft, setDraft] = useState<string | null>(null);
    const save = () => {
        const value = Number(draft);
        if (!(value > 0 && value <= 100)) return;
        prices.upsert.mutate(
            {
                priceListId: row.list.id,
                minQuantity: tier.minQuantity,
                type: 'PERCENTAGE_DISCOUNT',
                percentage: value,
            },
            {
                onSuccess: () => setDraft(null),
                onError: error =>
                    toast.error(t`Could not save the percentage`, { description: error.message }),
            },
        );
    };
    if (draft === null) {
        return (
            <Button
                type="button"
                variant="ghost"
                size="sm"
                className="-mr-2"
                aria-label={t`Edit the percentage in ${row.list.name}`}
                onClick={() => setDraft(String(tier.percentage ?? ''))}
            >
                <TierValue row={row} tier={tier} />
            </Button>
        );
    }
    return (
        <div
            className="flex items-center gap-1 justify-end"
            onKeyDown={e => onEditorKey(e, save, () => setDraft(null))}
        >
            <Input
                type="number"
                min={0.01}
                max={100}
                step={0.5}
                className="w-20"
                value={draft}
                onChange={event => setDraft(event.target.value)}
                aria-label={t`Percentage off`}
                autoFocus
            />
            <span className="text-sm text-muted-foreground">
                <Trans>% off</Trans>
            </span>
            <Button type="button" size="sm" onClick={save} disabled={prices.upsert.isPending}>
                <Trans>Save</Trans>
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>
                <Trans>Cancel</Trans>
            </Button>
        </div>
    );
}

/** The editable value of a tier: a price, a percentage, or a list rule which only an entry overrides. */
export function TierEditor(
    props: Readonly<{
        row: VariantPriceRow;
        tier: PriceTier;
        prices: VariantPricesApi;
        align?: 'start' | 'end';
    }>,
): ReactNode {
    if (props.tier.kind === 'percentage') {
        return <InlinePercentage {...props} />;
    }
    return <InlinePrice {...props} />;
}

/** "Quantity 10+" for a tier, nothing for the first. */
export function TierQuantity({ tier }: Readonly<{ tier: PriceTier }>) {
    if (tier.minQuantity <= 1) {
        return null;
    }
    return (
        <span className="text-muted-foreground tabular-nums">
            <Trans>From {tier.minQuantity}</Trans>
        </span>
    );
}
