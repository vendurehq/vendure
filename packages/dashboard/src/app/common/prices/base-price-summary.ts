/** A row of `ProductVariant.basePriceSummaries`. Its `price` is null when a Store lacks the price. */
export interface BasePriceSummary {
    currencyCode: string;
    price: number | null;
    /** The Store which owns the price. Null for a global default price. */
    storeId?: string | null;
}

/** The base prices of a variant in one currency. */
export interface CurrencyBasePrices {
    currencyCode: string;
    /** The lowest and the highest price. They differ when Stores have prices of their own. */
    lowest: number;
    highest: number;
}

export interface BasePriceOverview {
    prices: CurrencyBasePrices[];
    /** The currencies in which a Store sells the variant and has no price for it. */
    missing: string[];
}

/**
 * Sums up the base prices of a variant for a cell of a list, by currency in the order of the server.
 *
 * With one Store, its own price replaces the global default price of the same currency, because
 * nothing sells at the default then. With several Stores both can apply.
 */
export function getBasePriceOverview(
    summaries: readonly BasePriceSummary[],
    { severalStores }: { severalStores: boolean },
): BasePriceOverview {
    const storeCurrencies = new Set(summaries.filter(s => s.storeId).map(s => s.currencyCode));
    const applied = severalStores
        ? summaries
        : summaries.filter(s => s.storeId || !storeCurrencies.has(s.currencyCode));
    const prices = new Map<string, CurrencyBasePrices>();
    const missing = new Set<string>();
    for (const { currencyCode, price } of applied) {
        if (price === null) {
            missing.add(currencyCode);
            continue;
        }
        const current = prices.get(currencyCode);
        prices.set(currencyCode, {
            currencyCode,
            lowest: Math.min(price, current?.lowest ?? price),
            highest: Math.max(price, current?.highest ?? price),
        });
    }
    return { prices: [...prices.values()], missing: [...missing] };
}
