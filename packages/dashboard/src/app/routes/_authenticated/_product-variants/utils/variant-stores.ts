import type { NotPurchasableCause } from '@/vdb/components/shared/purchasable-status.js';
import type { ProductVariantStoreListingRow } from '@/vdb/hooks/use-store-listings.js';

import type { StoreAvailability } from '../components/use-variant-availability.js';
import { hasMoreMarkets, type AvailabilityRow } from '../components/variant-availability-model.js';

import { MAX_PLAIN_ROWS } from './store-rows.js';

/** Something about the variant in a Store that the operator may have to act on. */
export type StoreException =
    | { kind: 'paused' }
    | { kind: 'missing-price'; currencyCode: string }
    | { kind: 'pending'; count: number }
    | { kind: 'reason'; reason: NotPurchasableCause }
    | { kind: 'no-market' }
    | { kind: 'no-sales-channel' };

/** In how many Markets of a Store a guest can buy the variant. */
export interface StoreReach {
    reached: number;
    checked: number;
    /** The Store has more Markets than the check covers. */
    more: boolean;
}

export interface VariantStoreRow {
    listing: ProductVariantStoreListingRow;
    exceptions: StoreException[];
    /** Undefined until the Store is checked, and for a Store that does not sell the variant. */
    reach?: StoreReach;
}

/** The exceptions the page knows without a check of the Store. */
function listingExceptions(
    listing: ProductVariantStoreListingRow,
    missingCurrencies: string[],
): StoreException[] {
    const pending = listing.sellerListings.filter(({ status }) => status === 'PENDING').length;
    return [
        ...(listing.status === 'PAUSED' ? [{ kind: 'paused' as const }] : []),
        ...(listing.status === 'LISTED'
            ? missingCurrencies.map(currencyCode => ({ kind: 'missing-price' as const, currencyCode }))
            : []),
        ...(pending ? [{ kind: 'pending' as const, count: pending }] : []),
    ];
}

/** The number of Markets in which a guest can buy the variant. */
function countReached(rows: AvailabilityRow[]) {
    return new Set(
        rows.flatMap(({ outcome, market }) => (outcome.kind === 'purchasable' && market ? [market.id] : [])),
    ).size;
}

/**
 * The Markets of a Store that need a look, from the check of the Store. Stock and prices always do. A
 * Market or a sales channel that does not offer the variant is a choice, which the number of reached
 * Markets shows, so it only counts when no Market is left.
 */
export function getMarketProblems(rows: AvailabilityRow[]) {
    const reached = countReached(rows);
    return rows.filter(({ outcome }) => {
        switch (outcome.kind) {
            case 'reason':
                return outcome.reason === 'PRICE_MISSING' || outcome.reason === 'OUT_OF_STOCK' || !reached;
            case 'no-market':
            case 'no-sales-channel':
                return !reached;
            default:
                return false;
        }
    });
}

function checkExceptions(rows: AvailabilityRow[]): StoreException[] {
    const exceptions = new Map<string, StoreException>();
    for (const { outcome, market } of getMarketProblems(rows)) {
        if (outcome.kind === 'reason') {
            const { reason } = outcome;
            if (reason === 'PRICE_MISSING' && market) {
                const { currencyCode } = market;
                exceptions.set(currencyCode, { kind: 'missing-price', currencyCode });
            } else {
                exceptions.set(reason, { kind: 'reason', reason });
            }
        } else if (outcome.kind === 'no-market' || outcome.kind === 'no-sales-channel') {
            exceptions.set(outcome.kind, { kind: outcome.kind });
        }
    }
    return [...exceptions.values()];
}

/** The variant in one Store: its listing, what is wrong, and the Markets it reaches. */
export function getVariantStoreRow(
    listing: ProductVariantStoreListingRow,
    missingCurrencies: string[],
    availability: StoreAvailability | undefined,
): VariantStoreRow {
    const exceptions = listingExceptions(listing, missingCurrencies);
    if (listing.status !== 'LISTED' || !availability?.store) {
        return { listing, exceptions };
    }
    const { store, rows } = availability;
    for (const exception of checkExceptions(rows)) {
        const known = exceptions.some(
            other =>
                other.kind === 'missing-price' &&
                // Without any price, the server says that the Store does not list the variant.
                (exception.kind === 'missing-price'
                    ? other.currencyCode === exception.currencyCode
                    : exception.kind === 'reason' && exception.reason === 'NOT_LISTED'),
        );
        if (!known) {
            exceptions.push(exception);
        }
    }
    return {
        listing,
        exceptions,
        reach: {
            reached: countReached(rows),
            checked: store.markets.items.length,
            more: hasMoreMarkets(store),
        },
    };
}

/**
 * The Stores to show, and to check, before the operator asks for the others: those with an
 * exception, then those that sell the variant, then the rest, up to {@link MAX_PLAIN_ROWS}.
 * Every Store with an exception is in it, however many there are.
 *
 * Only what the page knows without a check counts as an exception here: a paused listing, a missing
 * price and a pending Seller listing. A check is a request per Store and runs only for the Stores on
 * screen, so a Store that is out of stock, for example, is not moved up.
 */
export function storesToShowFirst(
    listings: ProductVariantStoreListingRow[],
    missingByStore: ReadonlyMap<string, string[]>,
) {
    const rank = (listing: ProductVariantStoreListingRow) =>
        listingExceptions(listing, missingByStore.get(listing.storeId) ?? []).length
            ? 0
            : listing.status === 'LISTED'
              ? 1
              : 2;
    return listings
        .map(listing => ({ id: listing.storeId, rank: rank(listing) }))
        .sort((a, b) => a.rank - b.rank)
        .filter(({ rank }, index) => rank === 0 || index < MAX_PLAIN_ROWS)
        .map(({ id }) => id);
}

/**
 * The Stores that the page shows and checks first, none when there are few enough to show them all.
 * Null while the order is not known: the prices tell which Stores miss one. Prices or listings that
 * fail to load count as known, so that the Stores are still checked, in the order of the server.
 */
export function getFirstStoreIds(
    listings: { isLoading: boolean; totalItems: number; items: ProductVariantStoreListingRow[] },
    missingByStore: ReadonlyMap<string, string[]>,
    pricesSettled: boolean,
) {
    if (listings.isLoading) {
        return null;
    }
    if (listings.totalItems <= MAX_PLAIN_ROWS) {
        return [];
    }
    return pricesSettled ? storesToShowFirst(listings.items, missingByStore) : null;
}
