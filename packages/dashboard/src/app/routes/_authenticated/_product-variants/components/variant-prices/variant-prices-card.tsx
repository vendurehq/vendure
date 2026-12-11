import { AffixedInput } from '@/vdb/components/data-input/affixed-input.js';
import { formatMoneyInputValue } from '@/vdb/components/data-input/money-input-utils.js';
import { PurchasableStatus } from '@/vdb/components/shared/purchasable-status.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { ErrorState } from '@/vdb/components/ui/state-views.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { formatStoreLabel } from '@/vdb/utils/store-listings.js';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { Link, useSearch } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';
import { Fragment } from 'react';

import { PriceInput } from './price-input.js';
import {
    applyPercentage,
    draftKey,
    DraftValue,
    MarketPrice,
    OtherPrice,
    PriceDraft,
    PriceTier,
    useMarketPurchasable,
    useVariantPrices,
} from './use-variant-prices.js';

/**
 * `?otherPrices=editable` shows the other prices of each Market as rows to edit, under the Market.
 * Without it, they are one read-only line per Market.
 */
export function useOtherPricesEditable() {
    const search = useSearch({ strict: false }) as { otherPrices?: string };
    return search.otherPrices === 'editable';
}

export interface VariantPricesCardProps {
    productVariantId: string;
    prices: ReturnType<typeof useVariantPrices>;
    draft: PriceDraft;
    onDraftChange: (key: string, value: DraftValue) => void;
    readOnly?: boolean;
}

/**
 * The prices of a variant in every Market of every Store, one row per Market, edited in place and
 * saved with the page. The base price of a Market is held in its Store's base list of the currency;
 * the Store's other lists which reach the Market follow it.
 */
export function VariantPricesCard({
    productVariantId,
    prices,
    draft,
    onDraftChange,
    readOnly,
}: Readonly<VariantPricesCardProps>) {
    const { t } = useLingui();
    const editableOthers = useOtherPricesEditable();
    const precision = useServerConfig()?.moneyStrategyPrecision ?? 2;
    const purchasable = useMarketPurchasable(
        productVariantId,
        prices.markets.map(row => row.market),
    );
    if (prices.isLoading) {
        return (
            <div className="grid gap-2">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
            </div>
        );
    }
    if (prices.error) {
        return <ErrorState title={t`Could not load the prices`} description={prices.error.message} />;
    }
    const valueOf = (key: string, saved: DraftValue): DraftValue => (key in draft ? draft[key] : saved);
    return (
        <Table data-testid="variant-prices">
            <TableHeader>
                <TableRow>
                    <TableHead>
                        <Trans>Market</Trans>
                    </TableHead>
                    <TableHead className="w-24">
                        <Trans>Currency</Trans>
                    </TableHead>
                    <TableHead className="w-48 text-right">
                        <Trans>Base price</Trans>
                    </TableHead>
                    <TableHead className="w-44">
                        <Trans>Purchasable</Trans>
                    </TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {prices.markets.map(row => {
                    const key = row.baseList ? draftKey(productVariantId, row.baseList.id) : undefined;
                    const saved: DraftValue =
                        row.entry?.price != null ? { type: 'FIXED_PRICE', price: row.entry.price } : null;
                    const value = key ? valueOf(key, saved) : null;
                    const base =
                        value?.type === 'FIXED_PRICE' ? value.price : (row.inherited?.amount ?? null);
                    const status = purchasable.get(row.market.id);
                    const hasOthers = row.others.length > 0;
                    return (
                        <Fragment key={row.market.id}>
                            <TableRow
                                className={hasOthers ? 'border-b-0' : undefined}
                                data-testid={`market-price-row-${row.market.code}`}
                            >
                                <TableCell className="align-top">
                                    <MarketLabel row={row} />
                                </TableCell>
                                <TableCell className="align-top text-muted-foreground">
                                    {row.market.currencyCode}
                                </TableCell>
                                <TableCell className="align-top">
                                    <div className="grid justify-items-end gap-1">
                                        <PriceInput
                                            aria-label={t`Base price in ${row.market.code}`}
                                            currency={row.market.currencyCode}
                                            value={value?.type === 'FIXED_PRICE' ? value.price : null}
                                            placeholder={
                                                row.inherited
                                                    ? formatMoneyInputValue(row.inherited.amount, precision)
                                                    : '—'
                                            }
                                            disabled={readOnly || !key}
                                            onChange={next =>
                                                key &&
                                                onDraftChange(
                                                    key,
                                                    next == null
                                                        ? null
                                                        : { type: 'FIXED_PRICE', price: next },
                                                )
                                            }
                                        />
                                        <BaseNote row={row} hasValue={value != null} />
                                    </div>
                                </TableCell>
                                <TableCell className="align-top">
                                    {status?.isLoading ? (
                                        <Skeleton className="h-[1lh] w-24" />
                                    ) : (
                                        <PurchasableStatus
                                            status={
                                                status?.data
                                                    ? // A Store which does not have the variant does not return it
                                                      (status.data.productVariant?.purchasable ?? {
                                                          isPurchasable: false,
                                                          reason: 'NOT_LISTED',
                                                      })
                                                    : undefined
                                            }
                                            compact
                                        />
                                    )}
                                </TableCell>
                            </TableRow>
                            {hasOthers && !editableOthers && (
                                <TableRow className="hover:bg-transparent">
                                    <TableCell colSpan={4} className="pt-0 pl-8">
                                        <OtherPricesLine row={row} base={base} />
                                    </TableCell>
                                </TableRow>
                            )}
                            {hasOthers &&
                                editableOthers &&
                                row.others.map((other, index) => (
                                    <OtherPriceRows
                                        key={other.list.id}
                                        productVariantId={productVariantId}
                                        other={other}
                                        base={base}
                                        last={index === row.others.length - 1}
                                        valueOf={valueOf}
                                        onDraftChange={onDraftChange}
                                        readOnly={readOnly}
                                    />
                                ))}
                        </Fragment>
                    );
                })}
            </TableBody>
        </Table>
    );
}

function MarketLabel({ row }: Readonly<{ row: MarketPrice }>) {
    const { t } = useLingui();
    const label = (code: string) => formatStoreLabel(code, t`Default channel`);
    const shared = row.sharedWith.map(market => label(market.code)).join(', ');
    return (
        <div className="grid gap-0.5">
            <span className="font-medium">{label(row.market.code)}</span>
            <span className="text-xs text-muted-foreground">
                <Trans>Store {label(row.store.code)}</Trans>
                {shared && (
                    <>
                        {' · '}
                        <Trans>Same base price as {shared}</Trans>
                    </>
                )}
            </span>
        </div>
    );
}

/** Where the base price comes from when the row has none of its own, or can't hold one. */
function BaseNote({ row, hasValue }: Readonly<{ row: MarketPrice; hasValue: boolean }>) {
    const { formatCurrency } = useLocalFormat();
    if (!row.baseList) {
        return (
            <span className="text-xs text-muted-foreground">
                <Trans>The Store has no base list in {row.market.currencyCode}</Trans>
            </span>
        );
    }
    if (hasValue || !row.inherited) {
        return null;
    }
    const amount = formatCurrency(row.inherited.amount, row.market.currencyCode);
    const list = row.inherited.list;
    return (
        <span className="text-xs text-muted-foreground">
            <Trans>
                Inherits {amount} from{' '}
                <TextLink tone="quiet" render={<Link to="/price-lists/$id" params={{ id: list.id }} />}>
                    {list.name}
                </TextLink>
            </Trans>
        </span>
    );
}

function useTierText() {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    return (tier: PriceTier, currency: string) => {
        const amount = tier.amount != null ? formatCurrency(tier.amount, currency) : null;
        const pct = tier.percentage != null ? Math.abs(tier.percentage) : 0;
        const value = amount ?? (tier.kind === 'fixed' ? '—' : t`${pct}% off, no base price`);
        if (tier.minQuantity <= 1) {
            return value;
        }
        return t`from ${tier.minQuantity}: ${value}`;
    };
}

/** The other prices of a Market as one quiet line: each list with what a buyer pays, linked. */
function OtherPricesLine({ row, base }: Readonly<{ row: MarketPrice; base: number | null }>) {
    const tierText = useTierText();
    return (
        <p className="text-xs text-muted-foreground" data-testid={`other-prices-${row.market.code}`}>
            <Trans>Also:</Trans>{' '}
            {row.others.map((other, index) => (
                <Fragment key={other.list.id}>
                    {index > 0 && ' · '}
                    <TextLink
                        tone="quiet"
                        render={<Link to="/price-lists/$id" params={{ id: other.list.id }} />}
                    >
                        {other.list.name}
                    </TextLink>{' '}
                    <span className="tabular-nums">
                        {withBase(other, base)
                            .map(tier => tierText(tier, other.list.currencyCode))
                            .join(', ')}
                    </span>
                </Fragment>
            ))}
        </p>
    );
}

/** The tiers of a list, a percentage resolved against the base price shown in the row. */
function withBase(other: OtherPrice, base: number | null): PriceTier[] {
    return other.tiers.map(tier =>
        tier.kind === 'fixed' || tier.percentage == null
            ? tier
            : {
                  ...tier,
                  amount: base != null ? applyPercentage(base, tier.percentage) : null,
              },
    );
}

function OtherPriceRows({
    productVariantId,
    other,
    base,
    last,
    valueOf,
    onDraftChange,
    readOnly,
}: Readonly<{
    productVariantId: string;
    other: OtherPrice;
    base: number | null;
    last: boolean;
    valueOf: (key: string, saved: DraftValue) => DraftValue;
    onDraftChange: (key: string, value: DraftValue) => void;
    readOnly?: boolean;
}>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    const currency = other.list.currencyCode;
    return (
        <>
            {other.tiers.map((tier, index) => {
                const key = draftKey(productVariantId, other.list.id, tier.minQuantity);
                const isLast = last && index === other.tiers.length - 1;
                const name = (
                    <div className="grid gap-0.5 pl-6">
                        <span>
                            {index === 0 ? (
                                <TextLink
                                    tone="quiet"
                                    render={<Link to="/price-lists/$id" params={{ id: other.list.id }} />}
                                >
                                    {other.list.name}
                                </TextLink>
                            ) : null}
                        </span>
                        <span className="text-xs text-muted-foreground">
                            <Plural value={tier.minQuantity} one="From # item" other="From # items" />
                        </span>
                    </div>
                );
                let control;
                if (tier.kind === 'fixed') {
                    const saved: DraftValue =
                        tier.entry?.price != null ? { type: 'FIXED_PRICE', price: tier.entry.price } : null;
                    const value = valueOf(key, saved);
                    control = (
                        <div className="grid justify-items-end">
                            <PriceInput
                                aria-label={t`${other.list.name} price from ${tier.minQuantity}`}
                                currency={currency}
                                value={value?.type === 'FIXED_PRICE' ? value.price : null}
                                placeholder="—"
                                disabled={readOnly}
                                onChange={next =>
                                    onDraftChange(
                                        key,
                                        next == null ? null : { type: 'FIXED_PRICE', price: next },
                                    )
                                }
                            />
                        </div>
                    );
                } else if (tier.kind === 'percentage') {
                    const saved: DraftValue =
                        tier.entry?.percentage != null
                            ? { type: 'PERCENTAGE_DISCOUNT', percentage: tier.entry.percentage }
                            : null;
                    const value = valueOf(key, saved);
                    const pct = value?.type === 'PERCENTAGE_DISCOUNT' ? value.percentage : null;
                    control = (
                        <div className="grid justify-items-end gap-1">
                            <AffixedInput
                                aria-label={t`${other.list.name} percentage off from ${tier.minQuantity}`}
                                type="number"
                                name={key}
                                ref={() => undefined}
                                onBlur={() => undefined}
                                className="text-right tabular-nums"
                                suffix={t`% off`}
                                value={pct ?? ''}
                                disabled={readOnly}
                                onChange={event =>
                                    onDraftChange(
                                        key,
                                        event.target.value === ''
                                            ? null
                                            : {
                                                  type: 'PERCENTAGE_DISCOUNT',
                                                  percentage: event.target.valueAsNumber,
                                              },
                                    )
                                }
                            />
                            <span className="text-xs text-muted-foreground tabular-nums">
                                {base != null && pct != null
                                    ? formatCurrency(applyPercentage(base, pct), currency)
                                    : '—'}
                            </span>
                        </div>
                    );
                } else {
                    const pct = Math.abs(tier.percentage ?? 0);
                    control = (
                        <div className="grid justify-items-end gap-0.5 text-right">
                            <span className="tabular-nums">
                                {base != null && tier.percentage != null
                                    ? formatCurrency(applyPercentage(base, tier.percentage), currency)
                                    : '—'}
                            </span>
                            <span className="text-xs text-muted-foreground">
                                <Trans>List rule: {pct}% off the base price</Trans>
                            </span>
                        </div>
                    );
                }
                return (
                    <TableRow
                        key={key}
                        className={isLast ? 'hover:bg-transparent' : 'border-b-0 hover:bg-transparent'}
                    >
                        <TableCell className="pt-0 align-top">{name}</TableCell>
                        <TableCell className="pt-0" />
                        <TableCell className="pt-0 align-top">{control}</TableCell>
                        <TableCell className="pt-0" />
                    </TableRow>
                );
            })}
        </>
    );
}
