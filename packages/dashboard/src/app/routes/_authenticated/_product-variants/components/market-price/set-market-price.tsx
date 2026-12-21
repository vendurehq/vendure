import { CustomerSelector } from '@/vdb/components/shared/customer-selector.js';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/vdb/components/ui/alert.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/vdb/components/ui/dialog.js';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/vdb/components/ui/field.js';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/vdb/components/ui/input-group.js';
import { Input } from '@/vdb/components/ui/input.js';
import { NativeSelect, NativeSelectOption } from '@/vdb/components/ui/native-select.js';
import { ErrorState } from '@/vdb/components/ui/state-views.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';
import { Globe, X } from 'lucide-react';
import { useState } from 'react';

import { usePriceAudiences } from '../../../_price-lists/hooks/use-variant-price-lists.js';
import { MAX_QUANTITY } from '../../utils/variant-prices.js';
import type { VariantPriceEditor } from '../use-variant-price-editor.js';

import { MARKET_PRICE_PRIORITY, type MarketPriceListMismatch } from './dedicated-list.js';
import { MarketPricePreview } from './market-price-preview.js';
import type { MarketConflict } from './market-price.js';
import { useMarketPrice, type MarketPrice } from './use-market-price.js';

function MarketReach({ price, variantId }: Readonly<{ price: MarketPrice; variantId: string }>) {
    const { t } = useLingui();
    const { hasPermissions } = usePermissions();
    const { market, store } = price;
    if (!market || !store) return null;
    const countries = market.countries.filter(country => country.enabled);
    if (countries.length === 1) {
        return (
            <p className="text-sm text-muted-foreground" data-testid="market-price-reach">
                <Trans>
                    Only buyers in {countries[0].name} pay this price. Other Markets keep their price.
                </Trans>
            </p>
        );
    }
    const names = countries.length ? countries.map(country => country.name).join(', ') : t`every country`;
    return (
        <Alert tone="info" data-testid="market-price-shared-market">
            <AlertTitle>
                <Trans>
                    {market.code} sells to {names}
                </Trans>
            </AlertTitle>
            <AlertDescription>
                <Trans>
                    A price for this Market applies in all of them. To charge a different price in one
                    country, give that country its own Market first.
                </Trans>
            </AlertDescription>
            <AlertAction className="flex flex-wrap items-center gap-3">
                {hasPermissions(['CreateSettings', 'CreateMarket']) ? (
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        render={
                            <Link
                                to="/markets/$id"
                                params={{ id: 'new' }}
                                search={{ storeId: store.id, variantId }}
                            />
                        }
                    >
                        <Trans>Add a Market</Trans>
                    </Button>
                ) : (
                    <span className="text-sm">
                        <Trans>Ask an administrator to set up a separate Market.</Trans>
                    </span>
                )}
                <TextLink render={<Link to="/stores/$id" params={{ id: store.id }} search={{ variantId }} />}>
                    <Trans>Markets of {store.code}</Trans>
                </TextLink>
            </AlertAction>
        </Alert>
    );
}

function ForeignList({ price }: Readonly<{ price: MarketPrice }>) {
    const { t } = useLingui();
    const list = price.foreign;
    if (!list) return null;
    // Each label stands on its own in a list, so no sentence is put together from translated parts.
    const labels: Record<MarketPriceListMismatch, string> = {
        base: t`Base list setting`,
        currency: t`Currency`,
        markets: t`Markets`,
        taxBasis: t`Tax basis`,
        audience: t`Audience`,
        dates: t`Start or end dates`,
        adjustment: t`List-wide adjustment`,
        priority: t`Priority ${list.priority} instead of ${MARKET_PRICE_PRIORITY}`,
        disabled: t`Enabled setting`,
    };
    return (
        <Alert tone="warning" data-testid="market-price-foreign-list">
            <AlertTitle>
                <Trans>The list for this Market price is not only this Market’s price</Trans>
            </AlertTitle>
            <AlertDescription className="space-y-2">
                <p>
                    <Trans>
                        {list.name} ({list.code}) differs from a Market price list in:
                    </Trans>
                </p>
                <ul className="list-disc ps-5">
                    {(price.state.data?.mismatches ?? []).map(mismatch => (
                        <li key={mismatch}>{labels[mismatch]}</li>
                    ))}
                </ul>
                <p>
                    <Trans>
                        The Dashboard does not write prices into it and cannot create a second list with its
                        code. Change it back, or ask the person who changed it.
                    </Trans>
                </p>
            </AlertDescription>
            <AlertAction>
                <TextLink render={<Link to="/price-lists/$id" params={{ id: list.id }} />}>
                    <Trans>Open price list</Trans>
                </TextLink>
            </AlertAction>
        </Alert>
    );
}

function ConflictRow({ conflict, audience }: Readonly<{ conflict: MarketConflict; audience: string }>) {
    const { formatDate } = useLocalFormat();
    const { list, effect, scheduled } = conflict;
    return (
        <li className="space-y-0.5 py-2 first:pt-0 last:pb-0" data-testid="market-price-conflict">
            <div className="flex flex-wrap items-baseline gap-x-2">
                <TextLink render={<Link to="/price-lists/$id" params={{ id: list.id }} />}>
                    {list.name}
                </TextLink>
                <span className="text-xs text-muted-foreground">
                    <Trans>Priority {list.priority}</Trans> · {audience}
                </span>
            </div>
            <p className="text-sm text-muted-foreground">
                {effect === 'wins' ? (
                    <Trans>Beats the Market price for this audience.</Trans>
                ) : (
                    <Trans>Same priority: the lower price wins.</Trans>
                )}{' '}
                {scheduled && list.validFrom && <Trans>Starts {formatDate(list.validFrom)}.</Trans>}{' '}
                {list.validUntil && <Trans>Ends {formatDate(list.validUntil)}.</Trans>}
            </p>
        </li>
    );
}

function MarketConflicts({ price, editor }: Readonly<{ price: MarketPrice; editor: VariantPriceEditor }>) {
    const { t } = useLingui();
    const { conflicts, store } = price;
    const audiences = usePriceAudiences(
        editor.context,
        conflicts.map(conflict => conflict.list),
    );
    if (!store || !price.target) return null;
    const audienceOf = (conflict: MarketConflict) =>
        conflict.list.targets
            .map(({ type, targetId }) => {
                const id = targetId ?? '';
                switch (type) {
                    case 'public':
                        return t`Public`;
                    case 'customerGroup':
                        return t`Customer group · ${audiences.groups.get(id) ?? id}`;
                    case 'customer':
                        return t`Customer · ${id}`;
                    case 'salesChannel':
                        return t`Sales Channel · ${audiences.channels.get(id) ?? id}`;
                    default:
                        return `${type} · ${id}`;
                }
            })
            .join(', ');
    const incomplete = price.listsIncomplete;
    if (!conflicts.length && !incomplete) {
        return (
            <p className="text-sm text-muted-foreground" data-testid="market-price-no-conflicts">
                <Trans>No other price list of {store.code} can beat this price in the Market.</Trans>
            </p>
        );
    }
    return (
        <section className="space-y-2" aria-labelledby="market-price-conflicts-title">
            <h3 id="market-price-conflicts-title" className="text-style-card-title">
                <Trans>Other prices in this Market</Trans>
            </h3>
            {conflicts.length > 0 && (
                <>
                    <ul className="divide-y">
                        {conflicts.map(conflict => (
                            <ConflictRow
                                key={conflict.list.id}
                                conflict={conflict}
                                audience={audienceOf(conflict)}
                            />
                        ))}
                    </ul>
                    <p className="text-xs text-muted-foreground">
                        <Trans>
                            The Market price keeps priority {MARKET_PRICE_PRIORITY}. To change which price
                            wins, edit these lists.
                        </Trans>
                    </p>
                </>
            )}
            {incomplete && (
                <p className="text-sm" data-testid="market-price-conflicts-unchecked">
                    <Trans>
                        Some price lists of {store.code} could not be checked. Ask an administrator who
                        manages its prices whether another list beats this price.
                    </Trans>
                </p>
            )}
        </section>
    );
}

function Assumptions({ price }: Readonly<{ price: MarketPrice }>) {
    const { t } = useLingui();
    const { hasPermissions } = usePermissions();
    const { channels, selling, channel, market } = price;
    if (!market) return null;
    const listed = channels.data?.items.length;
    const total = channels.data?.totalItems;
    return (
        <fieldset className="grid gap-4 @lg:grid-cols-3" data-testid="market-price-assumptions-form">
            <legend className="sr-only">
                <Trans>Buyer, quantity and Sales Channel of the estimate</Trans>
            </legend>
            <Field>
                <FieldLabel htmlFor="market-price-channel">
                    <Trans>Sales Channel</Trans>
                </FieldLabel>
                {channels.isError ? (
                    <FieldDescription>
                        {isForbiddenError(channels.error)
                            ? t`Your role cannot read Sales Channels, so buyer prices are not estimated.`
                            : t`Could not load Sales Channels.`}
                    </FieldDescription>
                ) : !channels.isLoading && !selling.length ? (
                    <FieldDescription>
                        <Trans>No Sales Channel sells in this Market.</Trans>
                    </FieldDescription>
                ) : (
                    <NativeSelect
                        id="market-price-channel"
                        value={channel?.id ?? ''}
                        disabled={channels.isLoading}
                        onChange={event => price.setChannel(event.target.value)}
                    >
                        {selling.map(item => (
                            <NativeSelectOption key={item.id} value={item.id}>
                                {item.code}
                            </NativeSelectOption>
                        ))}
                    </NativeSelect>
                )}
                {price.channelsTruncated && (
                    <FieldDescription data-testid="market-price-channels-truncated">
                        <Trans>
                            Only the first {listed} of {total} Sales Channels of this Store are listed.
                        </Trans>
                    </FieldDescription>
                )}
            </Field>
            <Field data-invalid={!price.validCount || undefined}>
                <FieldLabel htmlFor="market-price-quantity">
                    <Trans>Quantity</Trans>
                </FieldLabel>
                <Input
                    id="market-price-quantity"
                    type="number"
                    min={1}
                    max={MAX_QUANTITY}
                    step={1}
                    value={price.quantity}
                    aria-invalid={!price.validCount}
                    onChange={event => price.setQuantity(event.target.value)}
                />
                {!price.validCount && (
                    <FieldError>
                        <Trans>Enter a whole number of 1 or more.</Trans>
                    </FieldError>
                )}
            </Field>
            <Field>
                <FieldLabel>
                    <Trans>Buyer</Trans>
                </FieldLabel>
                <div className="flex min-h-8 flex-wrap items-center gap-2 text-sm">
                    <span data-testid="market-price-buyer">{price.buyer?.name ?? t`Guest`}</span>
                    {price.buyer ? (
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t`Estimate for a guest`}
                            onClick={() => price.setBuyer(null)}
                        >
                            <X />
                        </Button>
                    ) : (
                        hasPermissions(['ReadCustomer']) && (
                            <CustomerSelector
                                label={<Trans>Choose customer</Trans>}
                                onSelect={customer =>
                                    price.setBuyer({
                                        id: customer.id,
                                        name:
                                            `${customer.firstName} ${customer.lastName}`.trim() ||
                                            customer.emailAddress,
                                    })
                                }
                            />
                        )
                    )}
                </div>
            </Field>
        </fieldset>
    );
}

function MarketPriceForm({ price, editor }: Readonly<{ price: MarketPrice; editor: VariantPriceEditor }>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    const { market, store, stores, state } = price;
    const entry = state.data?.entry;
    const current = entry?.type === 'FIXED_PRICE' && entry.price != null ? entry.price : undefined;
    const invalid = price.amount !== '' && price.price === undefined;
    const listed = price.marketItems.length;
    const total = price.markets.data?.totalItems;
    return (
        <div className="@container min-w-0 space-y-5">
            <div className="grid gap-4 @lg:grid-cols-2">
                {stores.length > 1 && (
                    <Field>
                        <FieldLabel htmlFor="market-price-store">
                            <Trans>Store</Trans>
                        </FieldLabel>
                        <NativeSelect
                            id="market-price-store"
                            value={store?.id ?? ''}
                            onChange={event => price.setStore(event.target.value)}
                        >
                            <NativeSelectOption value="" disabled>
                                {t`Choose a Store`}
                            </NativeSelectOption>
                            {stores.map(item => (
                                <NativeSelectOption key={item.id} value={item.id}>
                                    {item.code}
                                </NativeSelectOption>
                            ))}
                        </NativeSelect>
                    </Field>
                )}
                <Field>
                    <FieldLabel htmlFor="market-price-market">
                        <Trans>Market</Trans>
                    </FieldLabel>
                    {price.markets.isError ? (
                        <FieldDescription>
                            {isForbiddenError(price.markets.error)
                                ? t`Your role cannot read the Markets of this Store.`
                                : t`Could not load Markets.`}
                        </FieldDescription>
                    ) : (
                        <NativeSelect
                            id="market-price-market"
                            value={market?.id ?? ''}
                            disabled={!store || price.markets.isLoading}
                            onChange={event => price.setMarket(event.target.value)}
                        >
                            <NativeSelectOption value="" disabled>
                                {t`Choose a Market`}
                            </NativeSelectOption>
                            {price.marketItems.map(item => {
                                const countries = item.countries.filter(country => country.enabled);
                                const reach = countries.length
                                    ? countries.length > 3
                                        ? t`${countries.length} countries`
                                        : countries.map(country => country.code).join(', ')
                                    : t`every country`;
                                return (
                                    <NativeSelectOption key={item.id} value={item.id}>
                                        {`${item.code} · ${item.currencyCode} · ${reach}`}
                                    </NativeSelectOption>
                                );
                            })}
                        </NativeSelect>
                    )}
                    {price.marketsTruncated && (
                        <FieldDescription data-testid="market-price-markets-truncated">
                            <Trans>
                                Only the first {listed} of {total} Markets of this Store are listed.
                            </Trans>
                        </FieldDescription>
                    )}
                </Field>
            </div>
            {market && store && (
                <>
                    <MarketReach price={price} variantId={editor.id!} />
                    {state.isError ? (
                        <ErrorState
                            size="sm"
                            title={t`Could not load the Market price of this variant`}
                            onRetry={() => void state.refetch()}
                        />
                    ) : (
                        <ForeignList price={price} />
                    )}
                    {price.mode === 'set' ? (
                        <Field data-invalid={invalid || undefined}>
                            <FieldLabel htmlFor="market-price-amount">
                                <Trans>Price in {market.code}</Trans>
                            </FieldLabel>
                            <InputGroup>
                                <InputGroupInput
                                    id="market-price-amount"
                                    inputMode="decimal"
                                    className="tabular-nums"
                                    value={price.amount}
                                    disabled={!!price.foreign || state.isLoading}
                                    aria-invalid={invalid}
                                    onChange={event => price.setAmount(event.target.value)}
                                    onBlur={price.formatAmount}
                                />
                                <InputGroupAddon align="inline-end">{market.currencyCode}</InputGroupAddon>
                            </InputGroup>
                            <FieldDescription>
                                {market.pricesIncludeTax ? (
                                    <Trans>Includes tax, as the Market’s prices do.</Trans>
                                ) : (
                                    <Trans>Excludes tax, as the Market’s prices do.</Trans>
                                )}{' '}
                                {current != null && (
                                    <Trans>
                                        The Market price is {formatCurrency(current, market.currencyCode)}{' '}
                                        now.
                                    </Trans>
                                )}
                            </FieldDescription>
                            {invalid && (
                                <FieldError>
                                    <Trans>Enter a valid amount of zero or more.</Trans>
                                </FieldError>
                            )}
                            {!state.data?.list && !price.canCreate && (
                                <FieldDescription>
                                    <Trans>
                                        Your role cannot create price lists, and this Market has no price list
                                        of its own yet. Ask an administrator who manages prices in{' '}
                                        {store.code}.
                                    </Trans>
                                </FieldDescription>
                            )}
                            {entry && (
                                <div>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => price.setMode('remove')}
                                    >
                                        <Trans>Remove Market price</Trans>
                                    </Button>
                                </div>
                            )}
                        </Field>
                    ) : (
                        <Alert tone="warning" data-testid="market-price-removal">
                            <AlertTitle>
                                <Trans>Remove the Market price of {market.code}?</Trans>
                            </AlertTitle>
                            <AlertDescription>
                                <Trans>
                                    Buyers then pay the price in the After removal column. The empty list
                                    stays in Price lists for the next Market price.
                                </Trans>
                            </AlertDescription>
                        </Alert>
                    )}
                    <MarketPricePreview price={price} />
                    <Assumptions price={price} />
                    <MarketConflicts price={price} editor={editor} />
                </>
            )}
            {price.failure && (
                <Alert tone="critical" data-testid="market-price-failure">
                    <AlertDescription>{price.failure}</AlertDescription>
                </Alert>
            )}
        </div>
    );
}

/**
 * Sets one price for one Market of a Store: a public, undated list of the Store for that Market,
 * created on the first save and reused after. The operator sees what buyers pay in each destination
 * before the save, and the other lists that can beat the price.
 */
export function SetMarketPrice({ editor }: Readonly<{ editor: VariantPriceEditor }>) {
    const [open, setOpen] = useState(false);
    const price = useMarketPrice(editor, open);
    if (!editor.id || !price.stores.length) return null;
    // The dialog saves on its own. Unsaved rows in the editor would hide what it changed.
    if (editor.isDirty) {
        return (
            <>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled
                    aria-describedby="market-price-blocked"
                >
                    <Globe />
                    <Trans>Set Market price</Trans>
                </Button>
                <span id="market-price-blocked" className="text-sm text-muted-foreground">
                    <Trans>Save or cancel the price changes first.</Trans>
                </span>
            </>
        );
    }
    return (
        <Dialog
            open={open}
            onOpenChange={next => {
                if (next) price.reset();
                setOpen(next);
            }}
        >
            <DialogTrigger render={<Button type="button" variant="outline" size="sm" />}>
                <Globe />
                <Trans>Set Market price</Trans>
            </DialogTrigger>
            <DialogContent size="xl" data-testid="market-price-dialog">
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Set Market price</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        <Trans>
                            One price for the buyers of one Market. It is saved in a public price list of the
                            Store for that Market, so the shared price and the other Markets keep theirs.
                        </Trans>
                    </DialogDescription>
                </DialogHeader>
                <MarketPriceForm price={price} editor={editor} />
                <DialogFooter>
                    {price.mode === 'remove' ? (
                        <>
                            <Button type="button" variant="outline" onClick={() => price.setMode('set')}>
                                <Trans>Keep price</Trans>
                            </Button>
                            <Button
                                type="button"
                                variant="destructive"
                                disabled={!price.canSave}
                                onClick={async () => {
                                    if (await price.save()) setOpen(false);
                                }}
                            >
                                <Trans>Remove Market price</Trans>
                            </Button>
                        </>
                    ) : (
                        <>
                            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                                <Trans>Cancel</Trans>
                            </Button>
                            <Button
                                type="button"
                                disabled={!price.canSave}
                                onClick={async () => {
                                    if (await price.save()) setOpen(false);
                                }}
                            >
                                <Trans>Save Market price</Trans>
                            </Button>
                        </>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
