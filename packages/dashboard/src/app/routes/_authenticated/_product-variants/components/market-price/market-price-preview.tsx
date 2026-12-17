import { PurchasableStatus } from '@/vdb/components/shared/purchasable-status.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { ErrorState } from '@/vdb/components/ui/state-views.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';

import type { VariantPriceList } from '../../../_price-lists/hooks/use-variant-price-lists.js';

import type { BuyerPriceRow, Destination } from './market-price.js';
import type { MarketPrice } from './use-market-price.js';

type Result = NonNullable<BuyerPriceRow['proposed']>;

function Source({ result, lists }: Readonly<{ result: Result; lists: Map<string, VariantPriceList> }>) {
    const { t } = useLingui();
    if (result.source === 'NEW_MARKET_PRICE') return <Trans>New Market price</Trans>;
    if (result.source === 'UNKNOWN' || !result.priceListId) return <Trans>Source unknown</Trans>;
    const list = lists.get(result.priceListId);
    const name = list?.name ?? t`Price list ${result.priceListId}`;
    const label = result.source === 'PRICE_LIST_ADJUSTMENT' ? t`${name}, list-wide adjustment` : name;
    return (
        <TextLink render={<Link to="/price-lists/$id" params={{ id: result.priceListId }} />}>
            {label}
        </TextLink>
    );
}

/**
 * One buyer price: availability first, then the gross estimate when the server could estimate the
 * tax, otherwise the amount on its own tax basis. An unknown price is never shown as zero.
 */
export function BuyerPrice({
    result,
    currencyCode,
    lists,
}: Readonly<{ result: Result; currencyCode: string; lists: Map<string, VariantPriceList> }>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    const rate = result.applicableTaxRate;
    const country = result.taxCountryCode;
    let amount: string | undefined;
    let basis: string | undefined;
    if (result.taxStatus === 'ESTIMATED' && result.estimatedPriceWithTax != null) {
        amount = formatCurrency(result.estimatedPriceWithTax, currencyCode);
        basis =
            rate != null && country
                ? t`incl. ${rate}% tax (${country})`
                : rate != null
                  ? t`incl. ${rate}% tax`
                  : t`incl. tax, rate not shown`;
    } else if (result.amount != null) {
        amount = formatCurrency(result.amount, currencyCode);
        basis = result.pricesIncludeTax
            ? t`incl. tax as entered, tax rate unknown`
            : result.pricesIncludeTax === false
              ? t`excl. tax, gross unknown`
              : t`tax basis unknown`;
    }
    return (
        <div className="min-w-0 space-y-1" data-testid="buyer-price" data-status={result.status}>
            {result.status === 'UNAVAILABLE' && (
                <PurchasableStatus status={{ isPurchasable: false, reason: result.reason }} compact />
            )}
            {result.status === 'MISSING' ? (
                <PurchasableStatus status={{ isPurchasable: false, reason: 'PRICE_MISSING' }} compact />
            ) : amount ? (
                <p>
                    <span className="font-medium tabular-nums">{amount}</span>{' '}
                    <span className="text-muted-foreground">{basis}</span>
                </p>
            ) : (
                <p className="text-muted-foreground">
                    <Trans>Unknown</Trans>
                </p>
            )}
            {result.status !== 'MISSING' && (
                <p className="text-xs text-muted-foreground">
                    <Source result={result} lists={lists} />
                </p>
            )}
        </div>
    );
}

function DestinationName({ destination }: Readonly<{ destination: Destination }>) {
    return (
        <div className="min-w-0">
            <div className="font-medium break-words">{destination.label}</div>
            <div className="text-xs text-muted-foreground">
                {!destination.target ? (
                    <Trans>Other Market, not changed</Trans>
                ) : destination.countryCode ? (
                    destination.countryCode
                ) : (
                    <Trans>Every country, Market tax setup</Trans>
                )}
            </div>
        </div>
    );
}

/** What buyers pay now and after the change, per destination. */
export function MarketPricePreview({ price }: Readonly<{ price: MarketPrice }>) {
    const { t } = useLingui();
    const { preview, destinations, hidden, market, mode, buyer, channel, quantity, validCount } = price;
    const lists = new Map(price.lists.map(list => [list.id, list]));
    const rows = preview.data;
    const changing = !!rows?.some(row => row.proposed);
    const currency = market?.currencyCode ?? '';
    if (!market) return null;
    if (preview.isError && !rows) {
        return (
            <ErrorState
                size="sm"
                data-testid="market-price-preview-error"
                title={
                    isForbiddenError(preview.error)
                        ? t`Your role cannot check what buyers pay here. Ask an administrator who manages prices in this Store to review the price.`
                        : t`Could not estimate the buyer prices`
                }
                description={t`You can still save the price without the estimate.`}
                onRetry={isForbiddenError(preview.error) ? undefined : () => void preview.refetch()}
            />
        );
    }
    return (
        <section
            className="space-y-2"
            aria-labelledby="market-price-preview-title"
            data-testid="market-price-preview"
        >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 id="market-price-preview-title" className="text-style-card-title">
                    <Trans>What buyers pay per unit</Trans>
                </h3>
                {(preview.isFetching || price.previewStale) && rows && (
                    <span className="text-xs text-muted-foreground" role="status">
                        <Trans>Updating…</Trans>
                    </span>
                )}
            </div>
            <p className="text-sm text-muted-foreground" data-testid="market-price-assumptions">
                {channel && validCount ? (
                    buyer ? (
                        <Trans>
                            Estimate for {buyer.name}, quantity {quantity}, through the {channel.code} sales
                            channel.
                        </Trans>
                    ) : (
                        <Trans>
                            Estimate for a guest buyer, quantity {quantity}, through the {channel.code} sales
                            channel.
                        </Trans>
                    )
                ) : (
                    <Trans>Choose a sales channel and a quantity to estimate the buyer price.</Trans>
                )}{' '}
                <Trans>
                    Tax uses each destination’s rate. It does not check which Market a storefront sends buyers
                    to, or carts, promotions and delivery.
                </Trans>
            </p>
            {channel && validCount && (
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>
                                <Trans>Destination</Trans>
                            </TableHead>
                            <TableHead>
                                <Trans>Now</Trans>
                            </TableHead>
                            {changing && (
                                <TableHead>
                                    {mode === 'remove' ? (
                                        <Trans>After removal</Trans>
                                    ) : (
                                        <Trans>After saving</Trans>
                                    )}
                                </TableHead>
                            )}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {destinations.map((destination, index) => {
                            const row = rows?.[index];
                            return (
                                <TableRow
                                    key={`${destination.marketId}:${destination.countryCode ?? ''}`}
                                    data-testid="market-price-destination"
                                    data-target={destination.target || undefined}
                                >
                                    <TableCell className="align-top whitespace-normal">
                                        <DestinationName destination={destination} />
                                    </TableCell>
                                    <TableCell className="align-top whitespace-normal">
                                        {row ? (
                                            <BuyerPrice
                                                result={row.current}
                                                currencyCode={currency}
                                                lists={lists}
                                            />
                                        ) : (
                                            <Skeleton className="h-5 w-24" />
                                        )}
                                    </TableCell>
                                    {changing && (
                                        <TableCell className="align-top whitespace-normal">
                                            {row?.proposed && (
                                                <BuyerPrice
                                                    result={row.proposed}
                                                    currencyCode={currency}
                                                    lists={lists}
                                                />
                                            )}
                                        </TableCell>
                                    )}
                                </TableRow>
                            );
                        })}
                    </TableBody>
                </Table>
            )}
            {hidden > 0 && (
                <p className="text-xs text-muted-foreground">
                    <Trans>{hidden} more destinations are not estimated.</Trans>
                </p>
            )}
        </section>
    );
}
