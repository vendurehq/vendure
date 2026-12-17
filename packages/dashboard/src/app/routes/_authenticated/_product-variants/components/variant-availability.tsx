import { PickAStorePrompt } from '@/vdb/components/shared/pick-a-store-prompt.js';
import {
    PurchasableStatus,
    useNotPurchasableReasonHelp,
    useNotPurchasableReasonLabels,
    type PurchasableStatusProps,
} from '@/vdb/components/shared/purchasable-status.js';
import { Button } from '@/vdb/components/ui/button.js';
import { EmptyState, ErrorState } from '@/vdb/components/ui/state-views.js';
import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';
import {
    ListRow,
    ListRowContent,
    ListRowGroupHeading,
    ListRowMeta,
    ListRowTitle,
    ListRowTrailing,
} from '@vendure-io/ui/components/molecules/list-row';
import { SkeletonListRow } from '@vendure-io/ui/components/molecules/state-views/skeleton-parts';
import { LockKeyhole, Store, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';

import { useVariantAvailability, type StoreAvailability } from './use-variant-availability.js';
import {
    hasMoreMarkets,
    hasMoreSalesChannels,
    type AvailabilityOutcome,
    type AvailabilityRow,
    type AvailabilityStore,
} from './variant-availability-model.js';

/** The ids of the cards on the variant page that fix a reason here. */
export const VARIANT_PRICES_ANCHOR = 'variant-prices';
export const VARIANT_STOCK_ANCHOR = 'variant-stock';
export const VARIANT_STORES_ANCHOR = 'variant-stores';

export interface VariantAvailabilityProps {
    variantId: string;
    productId: string;
    /** Changes when the page saves something the answers depend on. */
    revision: unknown;
    /** The page holds changes that are not saved, which the answers do not include yet. */
    unsaved: boolean;
    /**
     * The `purchasable` field of the variant from the detail query: the answer for the active Store.
     * A role that cannot run the check still sees it.
     */
    purchasable?: PurchasableStatusProps['status'];
}

/**
 * Whether a guest can buy the variant in each Market of each Store, and, when not, why and where
 * to fix it. Every answer is the server's previewBuyerPrices for the saved variant.
 */
export function VariantAvailability({
    variantId,
    productId,
    revision,
    unsaved,
    purchasable,
}: Readonly<VariantAvailabilityProps>) {
    const availability = useVariantAvailability(variantId, revision);
    if (availability.unavailable === 'seller') {
        return (
            <EmptyState
                size="sm"
                icon={<Store />}
                title={<Trans>In a Seller scope, switch to a Store to see where this variant sells.</Trans>}
            >
                <PickAStorePrompt message={<Trans>Pick a Store to see purchasable status</Trans>} />
            </EmptyState>
        );
    }
    if (availability.unavailable === 'permissions') {
        return <WithoutPermissions purchasable={purchasable} />;
    }
    if (availability.isLoading) {
        return (
            <AvailabilityList>
                <SkeletonListRow leading="none" />
                <SkeletonListRow leading="none" />
            </AvailabilityList>
        );
    }
    if (availability.error) {
        return (
            <ErrorState
                size="sm"
                icon={<TriangleAlert />}
                title={<Trans>We could not load the Stores of this variant.</Trans>}
                onRetry={availability.refetch}
            />
        );
    }
    const { stores, notListed, shownStores, totalStores } = availability;
    if (!stores.length && !notListed.length) {
        return <EmptyState size="sm" title={<Trans>No Store has this variant.</Trans>} />;
    }
    return (
        <div className="flex flex-col gap-3" data-testid="variant-availability">
            {unsaved && (
                <p className="text-sm text-muted-foreground">
                    <Trans>This shows the saved variant. Save your changes to check them.</Trans>
                </p>
            )}
            <AvailabilityList>
                {stores.map(store => (
                    <StoreGroup
                        key={store.id}
                        availability={store}
                        variantId={variantId}
                        productId={productId}
                    />
                ))}
                {notListed.length > 0 && <NotListed stores={notListed} variantId={variantId} />}
            </AvailabilityList>
            {totalStores > shownStores && (
                <p className="text-sm text-muted-foreground">
                    <Trans>
                        Showing {shownStores} of {totalStores} Stores.
                    </Trans>
                </p>
            )}
        </div>
    );
}

/**
 * For a role that cannot run the check: the answer of the detail query for the active Store, or a
 * prompt to pick a Store, where that answer exists.
 */
function WithoutPermissions({
    purchasable,
}: Readonly<{ purchasable: VariantAvailabilityProps['purchasable'] }>) {
    const { store } = useScope();
    const needsPermission = (
        <Trans>The check needs permission to read Stores, Markets, sales channels and price lists.</Trans>
    );
    if (store && purchasable) {
        return (
            <div className="flex flex-col items-start gap-3" data-testid="variant-availability-fallback">
                <PurchasableStatus status={purchasable} />
                <p className="text-sm text-muted-foreground">{needsPermission}</p>
            </div>
        );
    }
    return (
        <EmptyState
            size="sm"
            icon={<LockKeyhole />}
            title={<Trans>Your role cannot check where this variant sells.</Trans>}
            description={needsPermission}
        >
            {!store && <PickAStorePrompt message={<Trans>Pick a Store to see purchasable status</Trans>} />}
        </EmptyState>
    );
}

/**
 * A row whose sentence takes a line of its own under the name and the status, so that it keeps the
 * full width of the card on a phone.
 */
const SENTENCE_ROW = 'flex-wrap gap-y-1 py-2.5';
const SENTENCE = 'basis-full text-sm text-foreground-secondary';

function AvailabilityList({ children }: Readonly<{ children: ReactNode }>) {
    return <div className="-ms-(--card-ps) -me-(--card-px)">{children}</div>;
}

function StoreGroup({
    availability,
    variantId,
    productId,
}: Readonly<{ availability: StoreAvailability; variantId: string; productId: string }>) {
    const { t } = useLingui();
    const { code, store, rows, checked, check, isLoading, forbidden, error, refetch } = availability;
    return (
        <>
            <ListRowGroupHeading render={<h3 />} data-testid={`availability-store-${code}`}>
                {code}
            </ListRowGroupHeading>
            {!checked ? (
                <ListRow data-testid={`availability-unchecked-${code}`}>
                    <ListRowContent>
                        <ListRowTitle className="font-normal text-muted-foreground">
                            <Trans>Not checked yet.</Trans>
                        </ListRowTitle>
                    </ListRowContent>
                    <ListRowTrailing>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-label={t`Check ${code}`}
                            onClick={check}
                        >
                            <Trans>Check</Trans>
                        </Button>
                    </ListRowTrailing>
                </ListRow>
            ) : isLoading ? (
                <SkeletonListRow leading="none" action={false} />
            ) : forbidden ? (
                <ListRow data-testid={`availability-forbidden-${code}`}>
                    <ListRowContent>
                        <ListRowTitle>
                            <Trans>Your role cannot check this Store.</Trans>
                        </ListRowTitle>
                    </ListRowContent>
                </ListRow>
            ) : error || !store ? (
                <ListRow>
                    <ListRowContent>
                        <ListRowTitle>
                            <Trans>We could not check this Store.</Trans>
                        </ListRowTitle>
                    </ListRowContent>
                    <ListRowTrailing>
                        <Button type="button" variant="outline" size="sm" onClick={refetch}>
                            <Trans>Try again</Trans>
                        </Button>
                    </ListRowTrailing>
                </ListRow>
            ) : (
                <>
                    {rows.map(row => (
                        <AvailabilityListRow
                            key={row.key}
                            testId={rowTestId(store, row, rows)}
                            row={row}
                            store={store}
                            variantId={variantId}
                            productId={productId}
                        />
                    ))}
                    <MorePages store={store} variantId={variantId} />
                </>
            )}
        </>
    );
}

function NotListed({
    stores,
    variantId,
}: Readonly<{ stores: Array<{ id: string; code: string }>; variantId: string }>) {
    const { t } = useLingui();
    return (
        <>
            <ListRowGroupHeading render={<h3 />}>{t`Other Stores`}</ListRowGroupHeading>
            <ListRow className={SENTENCE_ROW} data-testid="availability-not-listed">
                <ListRowContent>
                    {/* Every code, wrapped: a title would cut the list off. */}
                    <p className="text-sm font-medium break-words text-foreground">
                        {stores.map(store => store.code).join(', ')}
                    </p>
                </ListRowContent>
                <ListRowTrailing>
                    <StatusBadge appearance="icon" tone="neutral">
                        {t`Not listed`}
                    </StatusBadge>
                </ListRowTrailing>
                <p className={SENTENCE}>
                    <Trans>
                        The variant is not in these Stores.{' '}
                        <TextLink render={<PageLink anchor={VARIANT_STORES_ANCHOR} variantId={variantId} />}>
                            List it under Stores
                        </TextLink>
                        .
                    </Trans>
                </p>
            </ListRow>
        </>
    );
}

/** Says which part of the Store the check did not load: its Markets, its sales channels or both. */
function MorePages({ store, variantId }: Readonly<{ store: AvailabilityStore; variantId: string }>) {
    const moreMarkets = hasMoreMarkets(store);
    const moreSalesChannels = hasMoreSalesChannels(store);
    if (!moreMarkets && !moreSalesChannels) {
        return null;
    }
    const shownMarkets = store.markets.items.length;
    const totalMarkets = store.markets.totalItems;
    const shownSalesChannels = store.salesChannels.items.length;
    const totalSalesChannels = store.salesChannels.totalItems;
    return (
        <ListRow data-testid={`availability-more-${store.code}`}>
            <ListRowContent>
                {moreMarkets && (
                    <p className="text-sm text-muted-foreground">
                        <Trans>
                            Checked {shownMarkets} of {totalMarkets} Markets.{' '}
                            <TextLink render={<StoreLink storeId={store.id} variantId={variantId} />}>
                                Open the Store
                            </TextLink>{' '}
                            to see the rest.
                        </Trans>
                    </p>
                )}
                {moreSalesChannels && (
                    <p className="text-sm text-muted-foreground">
                        <Trans>
                            Checked {shownSalesChannels} of {totalSalesChannels} sales channels.{' '}
                            <TextLink render={<StoreLink storeId={store.id} variantId={variantId} />}>
                                Open the Store
                            </TextLink>{' '}
                            to see the rest.
                        </Trans>
                    </p>
                )}
            </ListRowContent>
        </ListRow>
    );
}

// A Market whose sales channels give different answers has a row for each answer, so the test id
// of each of its rows names the sales channels of the row too.
function rowTestId(store: AvailabilityStore, row: AvailabilityRow, rows: AvailabilityRow[]) {
    const { market } = row;
    if (!market) {
        return `availability-no-market-${store.code}`;
    }
    const split = rows.filter(other => other.market?.id === market.id).length > 1;
    const channels = split ? row.channels.map(channel => `-${channel.code}`).join('') : '';
    return `availability-row-${store.code}-${market.code}${channels}`;
}

function AvailabilityListRow({
    testId,
    row,
    store,
    variantId,
    productId,
}: Readonly<{
    testId: string;
    row: AvailabilityRow;
    store: AvailabilityStore;
    variantId: string;
    productId: string;
}>) {
    const { t } = useLingui();
    const reason = row.outcome.kind === 'reason' ? row.outcome.reason : undefined;
    const channelCodes = row.channels.map(channel => channel.code).join(', ');
    // Name the sales channels only when the Store has more than one.
    const meta = row.market
        ? store.salesChannels.items.length > 1 && channelCodes
            ? `${row.market.currencyCode} · ${channelCodes}`
            : row.market.currencyCode
        : undefined;
    return (
        <ListRow className={SENTENCE_ROW} data-testid={testId} data-outcome={reason ?? row.outcome.kind}>
            <ListRowContent>
                <ListRowTitle>{row.market?.code ?? t`All Markets`}</ListRowTitle>
                {meta && <ListRowMeta className="whitespace-normal">{meta}</ListRowMeta>}
            </ListRowContent>
            <ListRowTrailing>
                <OutcomeBadge outcome={row.outcome} />
            </ListRowTrailing>
            <Explanation row={row} store={store} variantId={variantId} productId={productId} />
        </ListRow>
    );
}

function OutcomeBadge({ outcome }: Readonly<{ outcome: AvailabilityOutcome }>) {
    const { t } = useLingui();
    const labels = useNotPurchasableReasonLabels();
    const label = (() => {
        switch (outcome.kind) {
            case 'purchasable':
                return t`Purchasable`;
            case 'unknown':
                return t`Unknown`;
            case 'paused':
                return t`Paused`;
            case 'no-sales-channel':
                return t`No sales channel`;
            case 'no-market':
                return t`No Market`;
            case 'reason':
                return labels[outcome.reason];
        }
    })();
    const tone =
        outcome.kind === 'purchasable' ? 'success' : outcome.kind === 'unknown' ? 'neutral' : 'warning';
    return (
        <StatusBadge appearance="icon" tone={tone}>
            {label}
        </StatusBadge>
    );
}

function Explanation({
    row,
    store,
    variantId,
    productId,
}: Readonly<{ row: AvailabilityRow; store: AvailabilityStore; variantId: string; productId: string }>) {
    const { outcome } = row;
    const help = useNotPurchasableReasonHelp();
    const sentence = (() => {
        switch (outcome.kind) {
            case 'purchasable':
                return null;
            case 'unknown':
                switch (outcome.cause) {
                    case 'sales-channels-not-loaded':
                        return (
                            <Trans>
                                <TextLink render={<StoreLink storeId={store.id} variantId={variantId} />}>
                                    Open the Store
                                </TextLink>{' '}
                                to check which sales channels allow this Market and which use it by default.
                            </Trans>
                        );
                    case 'price-calculation':
                        return <Trans>The configured price calculation could not be checked.</Trans>;
                    default:
                        return <Trans>The check returned no clear answer for this Market.</Trans>;
                }
            case 'paused':
                return (
                    <Trans>
                        The variant is paused in this Store.{' '}
                        <TextLink render={<PageLink anchor={VARIANT_STORES_ANCHOR} variantId={variantId} />}>
                            Resume it under Stores
                        </TextLink>
                        .
                    </Trans>
                );
            case 'no-market':
                return (
                    <Trans>
                        The Store has no Market to sell in.{' '}
                        <TextLink
                            render={
                                <Link
                                    to="/markets/$id"
                                    params={{ id: 'new' }}
                                    search={{ storeId: store.id, variantId }}
                                />
                            }
                        >
                            Add a Market
                        </TextLink>
                        .
                    </Trans>
                );
            case 'no-sales-channel':
                return (
                    <Trans>
                        No sales channel of the Store sells into this Market.{' '}
                        <TextLink render={<StoreLink storeId={store.id} variantId={variantId} />}>
                            Open the Store
                        </TextLink>{' '}
                        to allow the Market in a sales channel.
                    </Trans>
                );
            case 'reason':
                return (
                    <>
                        {help[outcome.reason]}{' '}
                        <ReasonFix row={row} variantId={variantId} productId={productId} />
                    </>
                );
        }
    })();
    return sentence ? <p className={SENTENCE}>{sentence}</p> : null;
}

/**
 * The link to the fix of a server reason. The reason itself is the sentence that
 * {@link PurchasableStatus} shows too, so the two never say different things.
 */
function ReasonFix({
    row,
    variantId,
    productId,
}: Readonly<{ row: AvailabilityRow; variantId: string; productId: string }>) {
    const { outcome, market, channels } = row;
    if (outcome.kind !== 'reason') {
        return null;
    }
    switch (outcome.reason) {
        case 'NOT_LISTED':
            return (
                <Trans>
                    Check the{' '}
                    <TextLink render={<Link to="/products/$id" params={{ id: productId }} />}>
                        product
                    </TextLink>{' '}
                    and the{' '}
                    <TextLink render={<PageLink anchor={VARIANT_PRICES_ANCHOR} variantId={variantId} />}>
                        prices
                    </TextLink>
                    .
                </Trans>
            );
        case 'MARKET_EXCLUDED':
            return market ? (
                <Trans>
                    <TextLink
                        render={<Link to="/markets/$id" params={{ id: market.id }} search={{ variantId }} />}
                    >
                        Open the Market
                    </TextLink>{' '}
                    to sell it there.
                </Trans>
            ) : null;
        case 'NOT_IN_SALES_CHANNEL': {
            const channel = channels[0];
            return channel ? (
                <Trans>
                    <TextLink
                        render={
                            <Link
                                to="/sales-channels/$id"
                                params={{ id: channel.id }}
                                search={{ variantId }}
                            />
                        }
                    >
                        Open the sales channel
                    </TextLink>{' '}
                    to offer it there.
                </Trans>
            ) : null;
        }
        case 'PRICE_MISSING': {
            const currencyCode = market?.currencyCode;
            return (
                <Trans>
                    <TextLink render={<PageLink anchor={VARIANT_PRICES_ANCHOR} variantId={variantId} />}>
                        Add a price in {currencyCode}
                    </TextLink>
                    .
                </Trans>
            );
        }
        case 'OUT_OF_STOCK':
            return (
                <Trans>
                    <TextLink render={<PageLink anchor={VARIANT_STOCK_ANCHOR} variantId={variantId} />}>
                        Check the stock
                    </TextLink>
                    .
                </Trans>
            );
        case 'NOT_VISIBLE_TO_BUYER':
        case 'NO_BUYER_PRICE':
            return null;
    }
}

function PageLink({
    anchor,
    variantId,
    ...props
}: Readonly<{ anchor: string; variantId: string }> & Record<string, unknown>) {
    return <Link {...props} to="/product-variants/$id" params={{ id: variantId }} hash={anchor} />;
}

function StoreLink({
    storeId,
    variantId,
    ...props
}: Readonly<{ storeId: string; variantId: string }> & Record<string, unknown>) {
    return <Link {...props} to="/stores/$id" params={{ id: storeId }} search={{ variantId }} />;
}
