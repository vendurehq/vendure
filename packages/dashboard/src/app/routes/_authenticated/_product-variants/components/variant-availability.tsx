import { PickAStorePrompt } from '@/vdb/components/shared/pick-a-store-prompt.js';
import {
    PurchasableStatus,
    useNotPurchasableCauseHelp,
    useNotPurchasableCauseLabels,
    type PurchasableStatusProps,
} from '@/vdb/components/shared/purchasable-status.js';
import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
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
import { useState, type ReactNode } from 'react';

import { BuyerPrice } from '../../../../common/prices/market-price/market-price-preview.js';
import type { VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';
import { getMarketProblems } from '../utils/variant-stores.js';

import { ShowAllStores, ShownStoresNote } from './show-all-stores.js';
import { useVariantAvailability, type StoreAvailability } from './use-variant-availability.js';
import {
    hasMoreMarkets,
    hasMoreSalesChannels,
    type AvailabilityOutcome,
    type AvailabilityRow,
    type AvailabilityStore,
    type PreviewBuyer,
} from './variant-availability-model.js';

const NO_LISTS = new Map<string, VariantPriceList>();

/** The ids of the cards on the variant page that fix a reason here. */
export const VARIANT_PRICES_ANCHOR = 'variant-prices';
export const VARIANT_STOCK_ANCHOR = 'variant-stock';
export const VARIANT_STORES_ANCHOR = 'variant-stores';

export interface VariantAvailabilityProps {
    variantId: string;
    productId: string;
    /** Who buys. A guest who buys one unit when left out. */
    buyer?: PreviewBuyer;
    /** The Stores to show and to check first. Null while the page does not know them yet. */
    firstStoreIds?: readonly string[] | null;
    /** Chooses the buyer. It shows above the answers, when the role can run the check. */
    controls?: ReactNode;
    /** The price lists of the page by id, which name the list a price comes from. */
    lists?: Map<string, VariantPriceList>;
    /** Shows the prices of the variant, when a link to them is clicked. */
    onShowPrices?: () => void;
    /** The page holds changes that are not saved, which the answers do not include yet. */
    unsaved: boolean;
    /**
     * The `purchasable` field of the variant from the detail query: the answer for the active Store.
     * A role that cannot run the check still sees it.
     */
    purchasable?: PurchasableStatusProps['status'];
}

/**
 * What a buyer pays for the variant in each Market of each Store or, when they cannot buy it, why
 * and where to fix it. Every answer is the server's previewBuyerPrices for the saved variant.
 */
export function VariantAvailability({
    variantId,
    productId,
    buyer,
    firstStoreIds,
    controls,
    lists = NO_LISTS,
    onShowPrices,
    unsaved,
    purchasable,
}: Readonly<VariantAvailabilityProps>) {
    const availability = useVariantAvailability(variantId, buyer, firstStoreIds);
    const [showAll, setShowAll] = useState(false);
    // A Seller has no Store to pick, unless the administrator has a role in a Store too
    const hasStores = useScope().stores.items.length > 0;
    if (availability.unavailable === 'seller') {
        return (
            <EmptyState
                size="sm"
                icon={<Store />}
                title={<Trans>A Seller can't see where this variant sells.</Trans>}
            >
                {hasStores && <PickAStorePrompt message={<Trans>Pick a Store to see it</Trans>} />}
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
    // With many Stores, those without an answer wait behind "Show all".
    const visible = showAll ? stores : stores.filter(store => store.checked);
    const hiddenStores = stores.length - visible.length;
    return (
        <div className="flex flex-col gap-3" data-testid="variant-availability">
            {controls}
            {unsaved && (
                <p className="text-sm text-muted-foreground">
                    <Trans>This shows the saved variant. Save your changes to check them.</Trans>
                </p>
            )}
            <AvailabilityList>
                {visible.map(store => (
                    <StoreGroup
                        key={`${variantId}:${store.id}`}
                        availability={store}
                        // A shop with one Store does not name it.
                        named={totalStores > 1}
                        lists={lists}
                        variantId={variantId}
                        productId={productId}
                        onShowPrices={onShowPrices}
                    />
                ))}
                {hiddenStores === 0 && notListed.length > 0 && (
                    <NotListed stores={notListed} variantId={variantId} />
                )}
            </AvailabilityList>
            {hiddenStores > 0 && <ShowAllStores count={shownStores} onClick={() => setShowAll(true)} />}
            <ShownStoresNote shownStores={shownStores} totalStores={totalStores} />
        </div>
    );
}

/**
 * Why the variant does not sell in some Markets of a shop with one Store, and where to fix it.
 * Nothing while every Market sells it: the buyer preview has the full answer.
 */
export function OnlyStoreProblems({
    variantId,
    productId,
    lists = NO_LISTS,
    onShowPrices,
    purchasable,
}: Readonly<
    Pick<VariantAvailabilityProps, 'variantId' | 'productId' | 'lists' | 'onShowPrices' | 'purchasable'>
>) {
    const { unavailable, stores } = useVariantAvailability(variantId);
    if (unavailable === 'permissions') {
        return <WithoutPermissions purchasable={purchasable} />;
    }
    const [store] = stores;
    // The status of the card already says that the variant is paused.
    if (store?.status !== 'LISTED') {
        return null;
    }
    const rows = getMarketProblems(store.rows);
    if (!rows.length && !store.isLoading && !store.error && !store.forbidden) {
        return null;
    }
    return (
        <AvailabilityList>
            <StoreRows
                availability={{ ...store, rows }}
                lists={lists}
                variantId={variantId}
                productId={productId}
                onShowPrices={onShowPrices}
            />
        </AvailabilityList>
    );
}

/** For a role that cannot run the check: the answer of the detail query for the active Store. */
function WithoutPermissions({
    purchasable,
}: Readonly<{ purchasable: VariantAvailabilityProps['purchasable'] }>) {
    const { store } = useScope();
    const needsPermission = (
        <Trans>The check needs permission to read Stores, Markets, Sales Channels and price lists.</Trans>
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
        />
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

interface StoreGroupProps {
    availability: StoreAvailability;
    named: boolean;
    lists: Map<string, VariantPriceList>;
    variantId: string;
    productId: string;
    onShowPrices?: () => void;
}

function StoreGroup({ availability, named, ...props }: Readonly<StoreGroupProps>) {
    const storeCodeLabel = useStoreCodeLabel();
    const { code } = availability;
    return (
        <>
            {named && (
                <ListRowGroupHeading render={<h3 />} data-testid={`availability-store-${code}`}>
                    {storeCodeLabel(code)}
                </ListRowGroupHeading>
            )}
            <StoreRows availability={availability} {...props} />
        </>
    );
}

function StoreRows({
    availability,
    lists,
    variantId,
    productId,
    onShowPrices,
}: Readonly<Omit<StoreGroupProps, 'named'>>) {
    const { t } = useLingui();
    const storeCodeLabel = useStoreCodeLabel();
    const { code, checked, check, isLoading, forbidden, error, refetch } = availability;
    // The last answers stay while those for another buyer or quantity load, so the page keeps its
    // height.
    const [last, setLast] = useState(availability);
    if (availability.store && availability.store !== last.store) {
        setLast(availability);
    }
    const { store, rows } = isLoading ? last : availability;
    const name = storeCodeLabel(code);
    if (!checked) {
        return (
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
                        aria-label={t`Check ${name}`}
                        onClick={check}
                    >
                        <Trans>Check</Trans>
                    </Button>
                </ListRowTrailing>
            </ListRow>
        );
    }
    if (isLoading && !store) {
        return <SkeletonListRow leading="none" action={false} />;
    }
    if (forbidden) {
        return (
            <ListRow data-testid={`availability-forbidden-${code}`}>
                <ListRowContent>
                    <ListRowTitle>
                        <Trans>Your role cannot check this Store.</Trans>
                    </ListRowTitle>
                </ListRowContent>
            </ListRow>
        );
    }
    if (error || !store) {
        return (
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
        );
    }
    return (
        <div aria-busy={isLoading} className={isLoading ? 'opacity-50' : undefined}>
            {rows.map(row => (
                <AvailabilityListRow
                    key={row.key}
                    testId={rowTestId(store, row, rows)}
                    row={row}
                    store={store}
                    lists={lists}
                    variantId={variantId}
                    productId={productId}
                    onShowPrices={onShowPrices}
                />
            ))}
            <MorePages store={store} variantId={variantId} />
        </div>
    );
}

function NotListed({
    stores,
    variantId,
}: Readonly<{ stores: Array<{ id: string; code: string }>; variantId: string }>) {
    const { t } = useLingui();
    const storeCodeLabel = useStoreCodeLabel();
    return (
        <>
            <ListRowGroupHeading render={<h3 />}>{t`Other Stores`}</ListRowGroupHeading>
            <ListRow className={SENTENCE_ROW} data-testid="availability-not-listed">
                <ListRowContent>
                    {/* Every code, wrapped: a title would cut the list off. */}
                    <p className="text-sm font-medium break-words text-foreground">
                        {stores.map(store => storeCodeLabel(store.code)).join(', ')}
                    </p>
                </ListRowContent>
                <p className={SENTENCE}>
                    <Trans>
                        The variant is not in these Stores.{' '}
                        <TextLink render={<PageLink anchor={VARIANT_STORES_ANCHOR} variantId={variantId} />}>
                            List it under Availability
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
                            Checked {shownSalesChannels} of {totalSalesChannels} Sales Channels.{' '}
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

interface AvailabilityListRowProps {
    row: AvailabilityRow;
    store: AvailabilityStore;
    variantId: string;
    productId: string;
    onShowPrices?: () => void;
}

function AvailabilityListRow({
    testId,
    lists,
    ...props
}: Readonly<AvailabilityListRowProps & { testId: string; lists: Map<string, VariantPriceList> }>) {
    const { t } = useLingui();
    const { row, store } = props;
    const { market, outcome, price } = row;
    const reason = outcome.kind === 'reason' ? outcome.reason : undefined;
    const channelCodes = row.channels.map(channel => channel.code).join(', ');
    // Name the sales channels only when the Store has more than one.
    const meta = market
        ? store.salesChannels.items.length > 1 && channelCodes
            ? `${market.currencyCode} · ${channelCodes}`
            : market.currencyCode
        : undefined;
    const priced = outcome.kind === 'purchasable' && !!market && !!price;
    return (
        <ListRow className={SENTENCE_ROW} data-testid={testId} data-outcome={reason ?? outcome.kind}>
            <ListRowContent>
                <div className="flex min-w-0 flex-wrap items-center gap-x-2">
                    <ListRowTitle>{market?.code ?? t`All Markets`}</ListRowTitle>
                    {/* A price says that the variant sells. Anything else says so in words. */}
                    {!priced && <OutcomeBadge outcome={outcome} />}
                </div>
                {meta && <ListRowMeta className="whitespace-normal">{meta}</ListRowMeta>}
            </ListRowContent>
            {priced && (
                <ListRowTrailing className="max-w-[65%] shrink text-end text-foreground">
                    <BuyerPrice result={price} currencyCode={market.currencyCode} lists={lists} />
                </ListRowTrailing>
            )}
            <Explanation {...props} />
        </ListRow>
    );
}

function OutcomeBadge({ outcome }: Readonly<{ outcome: AvailabilityOutcome }>) {
    const { t } = useLingui();
    const labels = useNotPurchasableCauseLabels();
    const label = (() => {
        switch (outcome.kind) {
            case 'purchasable':
                return t`Purchasable`;
            case 'unknown':
                return t`Unknown`;
            case 'paused':
                return t`Paused`;
            case 'no-sales-channel':
                return t`No Sales Channel`;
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

function Explanation(props: Readonly<AvailabilityListRowProps>) {
    const { row, store, variantId } = props;
    const { outcome } = row;
    const help = useNotPurchasableCauseHelp();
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
                                to check which Sales Channels allow this Market and which use it by default.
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
                            Resume it under Availability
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
                                    search={{ store: store.id, variantId }}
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
                        No Sales Channel of the Store sells into this Market.{' '}
                        <TextLink render={<StoreLink storeId={store.id} variantId={variantId} />}>
                            Open the Store
                        </TextLink>{' '}
                        to allow the Market in a Sales Channel.
                    </Trans>
                );
            case 'reason':
                return (
                    <>
                        {help[outcome.reason]} <ReasonFix {...props} />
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
function ReasonFix({ row, variantId, productId, onShowPrices }: Readonly<AvailabilityListRowProps>) {
    const { outcome, market, channels } = row;
    const pricesLink = (
        <PageLink anchor={VARIANT_PRICES_ANCHOR} variantId={variantId} onClick={onShowPrices} />
    );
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
                    and the <TextLink render={pricesLink}>prices</TextLink>.
                </Trans>
            );
        case 'NOT_IN_MARKET':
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
                        Open the Sales Channel
                    </TextLink>{' '}
                    to offer it there.
                </Trans>
            ) : null;
        }
        case 'PRICE_MISSING': {
            const currencyCode = market?.currencyCode;
            return (
                <Trans>
                    <TextLink render={pricesLink}>Add a price in {currencyCode}</TextLink>.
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
        case 'PRICE_ON_REQUEST':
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
