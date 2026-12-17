import type { NotPurchasableReason } from '@/vdb/components/shared/purchasable-status.js';

/**
 * Variants per page, the same as the server default (`MISSING_PRICES_DEFAULT_TAKE`). The page
 * previews the buyer price of every row in one request, one selection per row. The server takes at
 * most 100 variants per page and 100 selections per preview.
 */
export const MISSING_PRICES_PAGE_SIZE = 25;

/** Where the merchant came from, which the page links back to. */
export type MissingPricesOrigin = 'setup' | 'store';

/**
 * The search of the missing-prices page: the page number and where the merchant came from. Only
 * known values pass: no URL from the caller is ever navigated to.
 */
export function validateMissingPricesSearch(search: Record<string, unknown>): {
    page?: number;
    from?: MissingPricesOrigin;
} {
    const page = Number(search.page);
    return {
        page: Number.isSafeInteger(page) && page > 1 ? page : undefined,
        from: search.from === 'setup' || search.from === 'store' ? search.from : undefined,
    };
}

/** The link to the variants a missing-prices finding counts, which leads back to `from`. */
export function missingPricesLink(marketId: string, from: MissingPricesOrigin) {
    return { to: '/markets/$id/missing-prices', params: { id: marketId }, search: { from } } as const;
}

type Channel = {
    id: string;
    defaultMarket?: { id: string } | null;
    allowedMarkets: Array<{ id: string }>;
};

/**
 * The sales channel to preview buyer prices in: one that uses the Market by default, else the first
 * that allows it. None when no sales channel sells in the Market.
 */
export function previewSalesChannel<T extends Channel>(channels: T[], marketId: string): T | undefined {
    const allows = (channel: T) =>
        !channel.allowedMarkets.length || channel.allowedMarkets.some(market => market.id === marketId);
    return (
        channels.find(channel => channel.defaultMarket?.id === marketId && allows(channel)) ??
        channels.find(allows)
    );
}

type PreviewResult = {
    status: 'PRICED' | 'MISSING' | 'UNAVAILABLE' | 'UNKNOWN';
    reason?: NotPurchasableReason | null;
    price?: number | null;
    estimatedPriceWithTax?: number | null;
    taxStatus: 'ESTIMATED' | 'UNKNOWN';
};

/** What a row shows of the buyer preview. */
export type PreviewState =
    | { kind: 'missing' }
    | { kind: 'priced'; amount: number | undefined; includesTax: boolean }
    | { kind: 'unavailable'; reason: NotPurchasableReason | undefined }
    | { kind: 'unknown' };

/**
 * The buyer preview of a row. A variant on this page has no catalog price, so a price here comes
 * from the buyer price strategy, such as a converted price. The amount is the gross estimate only
 * when the tax is estimated; otherwise the net price, and none when that is unknown.
 */
export function previewState(result: PreviewResult | undefined): PreviewState {
    switch (result?.status) {
        case 'MISSING':
            return { kind: 'missing' };
        case 'PRICED': {
            const gross = result.taxStatus === 'ESTIMATED' ? result.estimatedPriceWithTax : undefined;
            return gross != null
                ? { kind: 'priced', amount: gross, includesTax: true }
                : { kind: 'priced', amount: result.price ?? undefined, includesTax: false };
        }
        case 'UNAVAILABLE':
            return { kind: 'unavailable', reason: result.reason ?? undefined };
        default:
            return { kind: 'unknown' };
    }
}
