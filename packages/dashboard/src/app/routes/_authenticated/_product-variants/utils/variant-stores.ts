import type { NotPurchasableCause } from '@/vdb/components/shared/purchasable-status.js';
import type { ProductVariantStoreListingRow } from '@/vdb/hooks/use-store-listings.js';

import type { StoreAvailability } from '../components/use-variant-availability.js';
import { hasMoreMarkets } from '../components/variant-availability-model.js';

import { MAX_PLAIN_STORES } from './store-rows.js';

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

/**
 * What stops the sale in a Market, from the check of the Store. Stock and prices are always worth a
 * look. A Market or a sales channel that does not offer the variant is a choice, which the number
 * of reached Markets shows, so it only counts when no Market is left.
 */
function checkExceptions({ rows }: StoreAvailability, reached: number): StoreException[] {
    const exceptions = new Map<string, StoreException>();
    for (const { outcome, market } of rows) {
        if (outcome.kind === 'reason') {
            const { reason } = outcome;
            if (reason === 'PRICE_MISSING' && market) {
                const { currencyCode } = market;
                exceptions.set(currencyCode, { kind: 'missing-price', currencyCode });
            } else if (reason === 'OUT_OF_STOCK' || !reached) {
                exceptions.set(reason, { kind: 'reason', reason });
            }
        } else if (!reached && (outcome.kind === 'no-market' || outcome.kind === 'no-sales-channel')) {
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
    const reached = new Set(
        rows.flatMap(({ outcome, market }) => (outcome.kind === 'purchasable' && market ? [market.id] : [])),
    ).size;
    for (const exception of checkExceptions(availability, reached)) {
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
        reach: { reached, checked: store.markets.items.length, more: hasMoreMarkets(store) },
    };
}

/**
 * The Stores to show, and to check, before the operator asks for the others: those with an
 * exception, then those that sell the variant, then the rest, up to {@link MAX_PLAIN_STORES}.
 * Every Store with an exception is in it, however many there are.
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
        .filter(({ rank }, index) => rank === 0 || index < MAX_PLAIN_STORES)
        .map(({ id }) => id);
}
