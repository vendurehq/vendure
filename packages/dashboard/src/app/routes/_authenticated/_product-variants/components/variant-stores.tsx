import { useNotPurchasableCauseLabels } from '@/vdb/components/shared/purchasable-status.js';
import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { EmptyState, ErrorState } from '@/vdb/components/ui/state-views.js';
import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import {
    useProductVariantStoreListings,
    type ProductVariantStoreListingRow,
    type StoreListingsState,
} from '@/vdb/hooks/use-store-listings.js';
import {
    getStoreListingActions,
    getTargetStatusForAction,
    type StoreListingAction,
} from '@/vdb/utils/store-listings.js';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import {
    ListRow,
    ListRowContent,
    ListRowMeta,
    ListRowTitle,
    ListRowTrailing,
} from '@vendure-io/ui/components/molecules/list-row';
import { SkeletonListRow } from '@vendure-io/ui/components/molecules/state-views/skeleton-parts';
import { MoreHorizontal, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { MAX_PLAIN_STORES } from '../utils/store-rows.js';
import {
    getVariantStoreRow,
    type StoreException,
    type StoreReach,
    type VariantStoreRow,
} from '../utils/variant-stores.js';

import { useVariantAvailability } from './use-variant-availability.js';

/** The most Stores one request returns. The search finds the others. */
export const STORES_PAGE_SIZE = 100;

type Listings = StoreListingsState<ProductVariantStoreListingRow>;

export interface VariantStoresProps {
    variantId: string;
    /** A Seller owns the product. Its Stores list it through Seller listings, not by themselves. */
    isSellerOwned: boolean;
    /** The currencies in which a Store sells the variant without a price, by Store. */
    missingByStore: ReadonlyMap<string, string[]>;
    /** The Stores to show first, and to check, when there are too many to show them all. */
    firstStoreIds: string[];
    /** Shows, on the same page, why the variant sells or not in each Market of a Store. */
    onShowPreview?: (storeId: string) => void;
    /** Why the variant sells or not, for a page without that view. */
    reasons?: ReactNode;
}

/**
 * Where the variant sells: a row per Store with what is wrong there, the Markets it reaches and the
 * actions on its listing. A shop with one Store has no row to name, only its status and the actions.
 */
export function VariantStores({
    variantId,
    isSellerOwned,
    missingByStore,
    firstStoreIds,
    onShowPreview,
    reasons,
}: Readonly<VariantStoresProps>) {
    const { t } = useLingui();
    const listings = useProductVariantStoreListings(variantId, STORES_PAGE_SIZE);
    const availability = useVariantAvailability(variantId, undefined, firstStoreIds);
    const storeCount = useStoreCount();
    const [showAll, setShowAll] = useState(false);
    // The number of Stores without a search
    const [total, setTotal] = useState(0);
    const searching = listings.searchTerm.trim().length > 0;
    if (!searching && !listings.isFetching && listings.totalItems !== total) {
        setTotal(listings.totalItems);
    }
    if (listings.isLoading) {
        return <StoresSkeleton stores={storeCount} />;
    }
    if (listings.isError) {
        return (
            <ErrorState
                size="sm"
                icon={<TriangleAlert />}
                title={<Trans>Failed to load Store listings.</Trans>}
                data-testid="store-listings-error"
            />
        );
    }
    const rows = listings.items.map(listing => {
        const store = availability.stores.find(({ id }) => id === listing.storeId);
        return {
            ...getVariantStoreRow(listing, missingByStore.get(listing.storeId) ?? [], store),
            checking: listing.status === 'LISTED' && (availability.isLoading || !!store?.isLoading),
        };
    });
    const actions = { listings, isSellerOwned, onShowPreview };
    const many = total > MAX_PLAIN_STORES;
    const [onlyRow] = rows;
    if (!many && rows.length === 1 && onlyRow) {
        return (
            <div className="space-y-4" data-testid="variant-stores-block">
                <SingleStore row={onlyRow} {...actions} />
                {reasons}
            </div>
        );
    }
    const first = firstStoreIds.flatMap(id => rows.find(row => row.listing.storeId === id) ?? []);
    const others = rows.filter(row => !first.includes(row));
    const visible = !many ? rows : searching || showAll ? [...first, ...others] : first;
    return (
        <div data-testid="variant-stores-block">
            {many && (
                <Input
                    type="search"
                    className="mb-2"
                    value={listings.searchTerm}
                    onChange={event => listings.setSearchTerm(event.target.value)}
                    aria-label={t`Search Stores`}
                    placeholder={t`Search Stores…`}
                    data-testid="store-listings-search"
                />
            )}
            {visible.length ? (
                <StoreList>
                    {visible.map(row => (
                        <StoreRow key={row.listing.storeId} row={row} {...actions} />
                    ))}
                </StoreList>
            ) : (
                <EmptyState size="sm" title={<Trans>No Stores found.</Trans>} />
            )}
            {many && !searching && !showAll && visible.length < total && (
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="-ms-2.5 mt-2"
                    onClick={() => setShowAll(true)}
                >
                    <Plural value={total} one="Show # Store" other="Show all # Stores" />
                </Button>
            )}
            {many && !searching && showAll && rows.length < total && (
                <p className="mt-2 text-sm text-muted-foreground">
                    <Trans>
                        Showing {rows.length} of {total} Stores. Search to find the others.
                    </Trans>
                </p>
            )}
        </div>
    );
}

/** Takes the height of the card with this number of Stores, so that the cards below stay in place. */
function StoresSkeleton({ stores }: Readonly<{ stores: number }>) {
    const many = stores > MAX_PLAIN_STORES;
    return (
        <div aria-hidden="true">
            {many && <Skeleton className="mb-2 h-8.5 w-full" />}
            <StoreList>
                {Array.from({ length: Math.min(Math.max(stores, 1), MAX_PLAIN_STORES) }, (_, index) => (
                    <SkeletonListRow key={index} leading="none" meta={false} className="py-2" />
                ))}
            </StoreList>
            {many && <Skeleton className="mt-2 h-7 w-32" />}
        </div>
    );
}

function StoreList({ children }: Readonly<{ children: ReactNode }>) {
    return <div className="-ms-(--card-ps) -me-(--card-px)">{children}</div>;
}

interface StoreRowState extends VariantStoreRow {
    /** The check of the Store is still running. */
    checking: boolean;
}

interface StoreActionsProps {
    row: StoreRowState;
    listings: Listings;
    isSellerOwned: boolean;
    onShowPreview?: (storeId: string) => void;
}

function useListingActionLabels(): Record<StoreListingAction, string> {
    const { t } = useLingui();
    return { list: t`List`, pause: t`Pause`, resume: t`Resume`, unlist: t`Unlist` };
}

function getActions({ row: { listing }, listings, isSellerOwned }: Readonly<StoreActionsProps>) {
    return isSellerOwned || !listings.canUpdateInStore(listing.storeId)
        ? []
        : getStoreListingActions(listing.status, listing.implicit);
}

function StoreRow(props: Readonly<StoreActionsProps>) {
    const { t } = useLingui();
    const storeCodeLabel = useStoreCodeLabel();
    const labels = useListingActionLabels();
    const { row, listings } = props;
    const { listing, exceptions, reach, checking } = row;
    const onShowPreview = listing.status === 'NOT_LISTED' ? undefined : props.onShowPreview;
    const name = storeCodeLabel(listing.storeCode);
    const actions = getActions(props);
    return (
        <>
            <ListRow
                className="gap-2 py-2"
                data-testid={`store-listing-row-${listing.storeCode}`}
                data-status={listing.status}
            >
                <ListRowContent>
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                        <ListRowTitle>{name}</ListRowTitle>
                        <Exceptions exceptions={exceptions} />
                    </div>
                </ListRowContent>
                <ListRowTrailing className="max-w-1/2 min-w-0 gap-1">
                    {checking ? (
                        <Skeleton className="h-4 w-20" />
                    ) : (
                        // The exceptions of the row say it all for the others
                        listing.status !== 'PAUSED' &&
                        reach?.reached !== 0 && (
                            <span className="min-w-20 truncate text-end">
                                <StoreSummary listing={listing} reach={reach} />
                            </span>
                        )
                    )}
                    {(actions.length > 0 || onShowPreview) && (
                        <DropdownMenu>
                            <DropdownMenuTrigger
                                render={
                                    <Button
                                        type="button"
                                        size="icon-sm"
                                        variant="ghost"
                                        disabled={listings.isMutating}
                                        aria-label={t`More actions for ${name}`}
                                    />
                                }
                            >
                                <MoreHorizontal />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent>
                                {actions.map(action => (
                                    <DropdownMenuItem
                                        key={action}
                                        onClick={() =>
                                            listings.setStoreStatus(
                                                listing.storeId,
                                                getTargetStatusForAction(action),
                                            )
                                        }
                                    >
                                        {labels[action]}
                                    </DropdownMenuItem>
                                ))}
                                {onShowPreview && (
                                    <DropdownMenuItem onClick={() => onShowPreview(listing.storeId)}>
                                        <Trans>Show buyer preview</Trans>
                                    </DropdownMenuItem>
                                )}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                </ListRowTrailing>
            </ListRow>
            <SellerListings listing={listing} listings={listings} storeName={name} />
        </>
    );
}

/** The state of the only Store, with its actions as buttons: there is no list to keep narrow. */
function SingleStore(props: Readonly<StoreActionsProps>) {
    const labels = useListingActionLabels();
    const {
        row: { listing },
        listings,
    } = props;
    const actions = getActions(props);
    return (
        <div data-testid={`store-listing-row-${listing.storeCode}`} data-status={listing.status}>
            <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
                <ListingStatusBadge status={listing.status} />
                <div className="flex flex-wrap items-center gap-1.5">
                    {actions.map(action => (
                        <Button
                            key={action}
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={listings.isMutating}
                            onClick={() =>
                                listings.setStoreStatus(listing.storeId, getTargetStatusForAction(action))
                            }
                        >
                            {labels[action]}
                        </Button>
                    ))}
                </div>
            </div>
            {listing.sellerListings.length > 0 && (
                <StoreList>
                    <SellerListings listing={listing} listings={listings} />
                </StoreList>
            )}
        </div>
    );
}

function ListingStatusBadge({ status }: Readonly<Pick<ProductVariantStoreListingRow, 'status'>>) {
    const { t } = useLingui();
    switch (status) {
        case 'LISTED':
            return <StatusBadge tone="success">{t`Listed`}</StatusBadge>;
        case 'PAUSED':
            return <StatusBadge tone="warning">{t`Paused`}</StatusBadge>;
        case 'NOT_LISTED':
            return <StatusBadge tone="neutral">{t`Not listed`}</StatusBadge>;
    }
}

function Exceptions({ exceptions }: Readonly<{ exceptions: StoreException[] }>) {
    const { t } = useLingui();
    const reasons = useNotPurchasableCauseLabels();
    const label = (exception: StoreException) => {
        switch (exception.kind) {
            case 'paused':
                return t`Paused`;
            case 'missing-price':
                return t`Missing ${exception.currencyCode}`;
            case 'pending':
                return t`${exception.count} pending`;
            case 'no-market':
                return t`No Market`;
            case 'no-sales-channel':
                return t`No Sales Channel`;
            case 'reason':
                return reasons[exception.reason];
        }
    };
    return exceptions.map(exception => (
        <StatusBadge key={label(exception)} appearance="icon" tone="warning">
            {label(exception)}
        </StatusBadge>
    ));
}

/** The end of a row: the Markets the variant reaches, or how the Store lists it. */
function StoreSummary({
    listing: { status },
    reach,
}: Readonly<{ listing: ProductVariantStoreListingRow; reach?: StoreReach }>) {
    if (status === 'NOT_LISTED') {
        return <Trans>Not listed</Trans>;
    }
    if (!reach) {
        return <Trans>Listed</Trans>;
    }
    const { reached, checked, more } = reach;
    if (reached < checked) {
        return (
            <Trans>
                {reached} of <Plural value={checked} one="# Market" other="# Markets" />
            </Trans>
        );
    }
    if (more) {
        return <Trans>{reached}+ Markets</Trans>;
    }
    return <Plural value={reached} one="# Market" other="# Markets" />;
}

/** The offers of Sellers for the variant in a Store, under the row of the Store. */
function SellerListings({
    listing,
    listings,
    storeName,
}: Readonly<{ listing: ProductVariantStoreListingRow; listings: Listings; storeName?: string }>) {
    const { t } = useLingui();
    const { storeId } = listing;
    return listing.sellerListings.map(({ id, seller, sellerId, status }) => {
        const name = seller?.name ?? sellerId ?? id;
        const label = storeName ? t`${name} in ${storeName}` : name;
        const canUpdate = listings.canUpdateListingInStore(storeId);
        const button = (text: string, next: 'LISTED' | 'PAUSED') => (
            <Button
                type="button"
                variant={status === 'PENDING' ? 'outline' : 'ghost'}
                size="sm"
                disabled={listings.isMutating}
                aria-label={t`${text} ${label}`}
                onClick={() => listings.setSellerListingStatus(id, next)}
            >
                {text}
            </Button>
        );
        return (
            <ListRow key={id} className="min-h-0 border-t-0 pb-2" data-testid={`seller-listing-row-${id}`}>
                <ListRowContent>
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2">
                        <ListRowMeta>{name}</ListRowMeta>
                        {status === 'PENDING' && (
                            <StatusBadge appearance="icon" tone="warning">{t`Pending`}</StatusBadge>
                        )}
                        {status === 'PAUSED' && (
                            <StatusBadge appearance="icon" tone="neutral">{t`Paused`}</StatusBadge>
                        )}
                    </div>
                </ListRowContent>
                <ListRowTrailing>
                    {status === 'PENDING' &&
                        listings.canApproveListingInStore(storeId) &&
                        button(t`Approve`, 'LISTED')}
                    {status === 'LISTED' && canUpdate && button(t`Pause`, 'PAUSED')}
                    {status === 'PAUSED' && canUpdate && button(t`Resume`, 'LISTED')}
                </ListRowTrailing>
            </ListRow>
        );
    });
}
