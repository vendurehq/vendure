/**
 * Test support only, not exported from the package: a plain, per-offer reading of RFC 6.7 rules 1
 * to 6, written without the SQL's shape, which the resolver's results are checked against. It is
 * ported from the price-list spike's reference resolver.
 */
export interface ReferenceList {
    id: string;
    code: string;
    ownerStoreId: string | null;
    ownerSellerId: string | null;
    currencyCode: string;
    priority: number;
    validFrom: Date | null;
    validUntil: Date | null;
    enabled: boolean;
    isBase: boolean;
    percentageAdjustment: number | null;
    pricesIncludeTax: boolean | null;
    createdAt: Date;
    marketIds: string[];
    targets: Array<{ type: string; targetId: string }>;
}

export interface ReferenceEntry {
    priceListId: string;
    productVariantId: string;
    type: 'FIXED_PRICE' | 'PERCENTAGE_DISCOUNT';
    price: number | null;
    percentage: number | null;
    minQuantity: number;
}

export interface ReferenceData {
    lists: ReferenceList[];
    entries: ReferenceEntry[];
    /** Variant id to whether its product is global (owned by neither a Store nor a Seller). */
    globalVariants: Map<string, boolean>;
}

export interface ReferenceScope {
    storeId: string;
    marketId: string;
    currencyCode: string;
    now: Date;
    targetKeys?: Array<{ type: string; targetId: string }>;
}

export interface ReferencePrice {
    price: number;
    priceListId: string;
    pricesIncludeTax: boolean | null;
}

/** A positive percentage is taken off: `20` is 20% off. Rounded half up, on 4-decimal percentages. */
export function applyPercentage(base: number, percentage: number): number {
    const scaled = Math.round(percentage * 10000);
    return Math.floor((base * (1_000_000 - scaled) + 500_000) / 1_000_000);
}

export function resolveReferencePrice(
    data: ReferenceData,
    scope: ReferenceScope,
    variantId: string,
    quantity: number,
): ReferencePrice | undefined {
    const isGlobal = data.globalVariants.get(variantId);
    if (isGlobal === undefined) {
        return undefined;
    }
    const targetKeys = [{ type: 'public', targetId: '' }, ...(scope.targetKeys ?? [])];
    const applies = (list: ReferenceList) =>
        list.enabled &&
        list.currencyCode === scope.currencyCode &&
        list.ownerSellerId == null &&
        (list.validFrom == null || list.validFrom.getTime() <= scope.now.getTime()) &&
        (list.validUntil == null || list.validUntil.getTime() > scope.now.getTime()) &&
        list.targets.some(t => targetKeys.some(k => k.type === t.type && k.targetId === t.targetId)) &&
        (list.marketIds.length === 0 || list.marketIds.includes(scope.marketId));
    // Rule 2: the entry with the highest minQuantity at or below the quantity.
    const entryOf = (list: ReferenceList) => {
        let best: ReferenceEntry | undefined;
        for (const entry of data.entries) {
            if (
                entry.priceListId === list.id &&
                entry.productVariantId === variantId &&
                entry.minQuantity <= quantity &&
                (!best || entry.minQuantity > best.minQuantity)
            ) {
                best = entry;
            }
        }
        return best;
    };
    // Rule 1: the Store's lists; the global lists only as the base of a global product.
    const own = data.lists.filter(l => l.ownerStoreId === scope.storeId && applies(l));
    let base: { price: number; list: ReferenceList } | undefined;
    for (const list of own.filter(l => l.isBase)) {
        const entry = entryOf(list);
        if (entry?.type === 'FIXED_PRICE' && entry.price != null) {
            base = { price: entry.price, list };
        }
    }
    if (!base && isGlobal) {
        // Rule 6: among the global lists, rules 2, 4 and 5 pick the global price.
        const globalPrices = data.lists
            .filter(l => l.ownerStoreId == null && applies(l))
            .map(list => ({ list, entry: entryOf(list) }))
            .filter(c => c.entry?.type === 'FIXED_PRICE' && c.entry.price != null)
            .map(c => ({ price: c.entry?.price as number, list: c.list }))
            .sort((a, b) => compare(a.list.priority, a.price, a.list, b.list.priority, b.price, b.list));
        base = globalPrices[0];
    }
    // A derived price keeps the tax basis of the base it is derived from.
    const candidates: Array<{
        priority: number;
        price: number;
        list: ReferenceList;
        pricesIncludeTax: boolean | null;
    }> = [];
    if (base) {
        // The base counts at priority 0 against the Store's lists, also a global sale's.
        candidates.push({
            priority: 0,
            price: base.price,
            list: base.list,
            pricesIncludeTax: base.list.pricesIncludeTax,
        });
    }
    for (const list of own.filter(l => !l.isBase)) {
        const entry = entryOf(list);
        let price: number | undefined;
        let pricesIncludeTax = base?.list.pricesIncludeTax ?? null;
        if (entry?.type === 'FIXED_PRICE' && entry.price != null) {
            price = entry.price;
            pricesIncludeTax = list.pricesIncludeTax;
        } else if (entry?.type === 'PERCENTAGE_DISCOUNT' && entry.percentage != null && base) {
            price = applyPercentage(base.price, entry.percentage); // rule 3
        } else if (!entry && list.percentageAdjustment != null && base) {
            price = applyPercentage(base.price, list.percentageAdjustment); // rules 2 and 3
        }
        if (price !== undefined) {
            candidates.push({ priority: list.priority, price, list, pricesIncludeTax });
        }
    }
    // Rules 4 and 5.
    candidates.sort((a, b) => compare(a.priority, a.price, a.list, b.priority, b.price, b.list));
    const winner = candidates[0];
    return winner
        ? { price: winner.price, priceListId: winner.list.id, pricesIncludeTax: winner.pricesIncludeTax }
        : undefined;
}

function compare(
    priorityA: number,
    priceA: number,
    listA: ReferenceList,
    priorityB: number,
    priceB: number,
    listB: ReferenceList,
): number {
    return (
        priorityB - priorityA ||
        priceA - priceB ||
        listA.createdAt.getTime() - listB.createdAt.getTime() ||
        compareIds(listA.id, listB.id)
    );
}

function compareIds(a: string, b: string): number {
    const na = Number(a);
    const nb = Number(b);
    if (Number.isInteger(na) && Number.isInteger(nb)) {
        return na - nb;
    }
    return a < b ? -1 : a > b ? 1 : 0;
}
