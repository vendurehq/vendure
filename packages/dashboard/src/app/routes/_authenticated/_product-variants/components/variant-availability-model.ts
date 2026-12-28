import type { NotPurchasableCause } from '@/vdb/components/shared/purchasable-status.js';
import type { StoreListingStatus } from '@/vdb/utils/store-listings.js';

import { allowsMarket } from '../../../../common/market-setup/market-setup.js';
import type { BuyerPriceRow } from '../../../../common/prices/market-price/market-price.js';
import { MAX_PLAIN_STORES } from '../utils/store-rows.js';

// The server evaluates at most 10 contexts in one preview. Each selection here is its own
// context, a Market and a sales channel of one Store, for the shop's own offer to a guest.
export const MAX_PREVIEW_CONTEXTS = 10;

// The contexts the check of one Store previews at most: 5 requests, sent one after another. A
// Store at the page limits of 50 Markets and 50 sales channels would otherwise need 250.
export const MAX_STORE_PREVIEW_CONTEXTS = 50;

// The Stores checked when the page opens. Each costs a request or more, so the others wait
// until the merchant asks for them.
export const MAX_INITIAL_STORE_CHECKS = MAX_PLAIN_STORES;

export interface AvailabilityMarket {
    id: string;
    code: string;
    currencyCode: string;
}

export interface AvailabilitySalesChannel {
    id: string;
    code: string;
    isDefault: boolean;
    allowedMarkets: Array<{ id: string; code: string }>;
}

export interface AvailabilityStore {
    id: string;
    code: string;
    status: StoreListingStatus;
    markets: { items: AvailabilityMarket[]; totalItems: number };
    salesChannels: { items: AvailabilitySalesChannel[]; totalItems: number };
}

export interface PreviewSelection {
    productVariantId: string;
    storeId: string;
    marketId: string;
    salesChannelId: string;
    /** Left out for a guest. */
    buyer?: { customerId: string };
    /** Left out for one unit. */
    quantity?: number;
}

/** Who the check is for. A guest who buys one unit when both are left out. */
export interface PreviewBuyer {
    customerId?: string;
    quantity?: number;
}

/** The unit price a buyer pays, and the list it comes from. */
export type BuyerPriceResult = BuyerPriceRow['current'];

export interface PreviewResult {
    marketId: string;
    salesChannelId: string;
    current: Pick<BuyerPriceResult, 'status' | 'reason'> & Partial<BuyerPriceResult>;
}

/**
 * What the row says. `purchasable` and `unknown` come straight from the preview, as does every
 * server reason. `paused` is the server's NOT_LISTED in a Store whose listing of the variant is
 * paused, so the fix is to resume it. The others are about the Store's setup: no sales channel
 * sells into the Market, or the Store has no Market the administrator can read.
 *
 * An `unknown` outcome names its cause when one is known. `price-calculation` is the server's
 * UNKNOWN status: it could not simulate the configured price calculation. A Market that no loaded
 * sales channel sells into is `sales-channels-not-loaded` when the Store has more sales channels
 * than were loaded, since one of those may sell into it. Without a cause, the preview gave no
 * answer, or an answer without a reason.
 */
export type AvailabilityOutcome =
    | { kind: 'purchasable' }
    | { kind: 'unknown'; cause?: 'price-calculation' | 'sales-channels-not-loaded' }
    | { kind: 'paused' }
    | { kind: 'reason'; reason: NotPurchasableCause }
    | { kind: 'no-sales-channel' }
    | { kind: 'no-market' };

export interface AvailabilityRow {
    key: string;
    market?: AvailabilityMarket;
    /** The sales channels this row covers. Empty for a row about the whole Store or Market. */
    channels: AvailabilitySalesChannel[];
    outcome: AvailabilityOutcome;
    /** What the buyer pays in these sales channels, when the server knows a price. */
    price?: BuyerPriceResult;
}

/**
 * The Stores to check: the first few that have the variant, listed or paused, and those the
 * merchant opened. A Store without the variant has nothing to check.
 */
export function storesToCheck(
    stores: Array<{ id: string; status: StoreListingStatus }>,
    opened: ReadonlySet<string>,
) {
    return new Set(
        stores
            .filter(store => store.status !== 'NOT_LISTED')
            .filter((store, index) => index < MAX_INITIAL_STORE_CHECKS || opened.has(store.id))
            .map(store => store.id),
    );
}

/**
 * The Store with only the Markets its check previews: the first Markets, with all their sales
 * channels, up to {@link MAX_STORE_PREVIEW_CONTEXTS}. The first Market is always checked. The card
 * says how many Markets it checked, as it does when a Store has more Markets than one page.
 */
export function limitPreview(store: AvailabilityStore): AvailabilityStore {
    const items: AvailabilityMarket[] = [];
    let contexts = 0;
    for (const market of store.markets.items) {
        contexts += channelsFor(store, market).length;
        if (items.length && contexts > MAX_STORE_PREVIEW_CONTEXTS) {
            break;
        }
        items.push(market);
    }
    return { ...store, markets: { ...store.markets, items } };
}

/** The Markets and sales channels to preview, in groups the server accepts in one request. */
export function previewSelections(
    variantId: string,
    store: AvailabilityStore,
    { customerId, quantity = 1 }: PreviewBuyer = {},
): PreviewSelection[][] {
    if (store.status === 'NOT_LISTED') {
        return [];
    }
    const selections = store.markets.items.flatMap(market =>
        channelsFor(store, market).map(channel => ({
            productVariantId: variantId,
            storeId: store.id,
            marketId: market.id,
            salesChannelId: channel.id,
            ...(customerId ? { buyer: { customerId } } : {}),
            ...(quantity > 1 ? { quantity } : {}),
        })),
    );
    const chunks: PreviewSelection[][] = [];
    for (let i = 0; i < selections.length; i += MAX_PREVIEW_CONTEXTS) {
        chunks.push(selections.slice(i, i + MAX_PREVIEW_CONTEXTS));
    }
    return chunks;
}

/**
 * One row per Market. A Market whose sales channels give different answers or prices gets one row
 * per answer, so each row names the sales channels it covers. A sales channel that does not offer
 * the variant always gets a row of its own, since each has its own fix.
 */
export function availabilityRows(store: AvailabilityStore, results: PreviewResult[]): AvailabilityRow[] {
    if (!store.markets.items.length) {
        return [{ key: `${store.id}:no-market`, channels: [], outcome: { kind: 'no-market' } }];
    }
    const rows: AvailabilityRow[] = [];
    for (const market of store.markets.items) {
        const channels = channelsFor(store, market);
        if (!channels.length) {
            const outcome: AvailabilityOutcome = hasMoreSalesChannels(store)
                ? { kind: 'unknown', cause: 'sales-channels-not-loaded' }
                : { kind: 'no-sales-channel' };
            rows.push({ key: `${market.id}:none`, market, channels, outcome });
            continue;
        }
        const groups = new Map<string, AvailabilityRow>();
        for (const channel of channels) {
            const result = results.find(r => r.marketId === market.id && r.salesChannelId === channel.id);
            const outcome = toOutcome(store, result);
            const price = toPrice(result);
            const id = groupId(outcome, channel, price);
            const row = groups.get(id) ?? { key: `${market.id}:${id}`, market, channels: [], outcome, price };
            row.channels.push(channel);
            groups.set(id, row);
        }
        rows.push(...groups.values());
    }
    return rows;
}

// The sales channels of a Market that share an answer share a row. A sales channel that does not
// offer the variant has a row of its own, since each has its own fix.
function groupId(
    outcome: AvailabilityOutcome,
    channel: AvailabilitySalesChannel,
    price: BuyerPriceResult | undefined,
) {
    switch (outcome.kind) {
        case 'purchasable':
            return price
                ? `${outcome.kind}:${price.priceListId ?? ''}:${price.amount ?? ''}:${price.estimatedPriceWithTax ?? ''}`
                : outcome.kind;
        case 'reason':
            return outcome.reason === 'NOT_IN_SALES_CHANNEL'
                ? `${outcome.reason}:${channel.id}`
                : outcome.reason;
        case 'unknown':
            return `unknown:${outcome.cause ?? ''}`;
        default:
            return outcome.kind;
    }
}

function toPrice({ current }: Partial<PreviewResult> = {}) {
    return current?.amount == null ? undefined : (current as BuyerPriceResult);
}

function toOutcome(store: AvailabilityStore, result: PreviewResult | undefined): AvailabilityOutcome {
    const current = result?.current;
    if (current?.status === 'UNKNOWN') {
        return { kind: 'unknown', cause: 'price-calculation' };
    }
    if (current?.status === 'PRICED') {
        return { kind: 'purchasable' };
    }
    if (!current?.reason) {
        return { kind: 'unknown' };
    }
    if (current.reason === 'NOT_LISTED' && store.status === 'PAUSED') {
        return { kind: 'paused' };
    }
    return { kind: 'reason', reason: current.reason };
}

/** The check covers only some Markets of the Store: one page, or fewer to bound its requests. */
export function hasMoreMarkets(store: AvailabilityStore) {
    return store.markets.totalItems > store.markets.items.length;
}

/** The Store has more sales channels than one page loads, so the check covers only some of them. */
export function hasMoreSalesChannels(store: AvailabilityStore) {
    return store.salesChannels.totalItems > store.salesChannels.items.length;
}

// The default sales channel first, then the others by code.
function channelsFor(store: AvailabilityStore, market: AvailabilityMarket) {
    return store.salesChannels.items
        .filter(channel => allowsMarket(channel, market.id))
        .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.code.localeCompare(b.code));
}
