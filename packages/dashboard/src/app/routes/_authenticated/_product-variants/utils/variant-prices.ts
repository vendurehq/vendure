import { formatMoneyInputValue } from '@/vdb/components/data-input/money-input-utils.js';
import { pickChangedCustomFields } from '@/vdb/framework/form-engine/utils.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';

import type {
    PriceStores,
    VariantPriceEntry,
    VariantPriceList,
} from '../../_price-lists/hooks/use-variant-price-lists.js';
import {
    canEditPriceList,
    sharedDefaultCode,
    priceListFieldRules,
    type PriceListOwner,
} from '../../_price-lists/utils/price-list-input.js';

// minQuantity is a signed 32-bit integer in the database and in the GraphQL input.
export const MAX_QUANTITY = 2_147_483_647;

/** The fields of a stored entry that a change to it expects to find unchanged. */
export type EntryRead = Pick<VariantPriceEntry, 'id' | 'updatedAt' | 'type' | 'price' | 'percentage'>;

export function readOf({ id, updatedAt, type, price, percentage }: EntryRead): EntryRead {
    return { id, updatedAt, type, price, percentage };
}

export interface PriceRow {
    list: VariantPriceList;
    id?: string;
    minQuantity: number;
    type: VariantPriceEntry['type'];
    value: string;
    customFields?: Record<string, unknown>;
    remove?: boolean;
    /** The stored entry as it was read, which a change to it expects to find unchanged. */
    read?: EntryRead;
}

export function priceKey(row: PriceRow) {
    return `${row.list.id}:${row.minQuantity}`;
}

/**
 * Puts a draft over the price that is stored now, when someone else changed the price it was
 * based on. The draft keeps what the operator changed: the amount and type, a removal, and
 * custom fields that differ from the price as it was read. Undefined when nothing is left to do.
 */
export function rebaseDraft(draft: PriceRow, read: PriceRow | undefined, stored: PriceRow | undefined) {
    if (draft.remove) {
        return stored ? { ...stored, remove: true } : undefined;
    }
    const customFields =
        stored && read
            ? { ...stored.customFields, ...pickChangedCustomFields(draft.customFields, read.customFields) }
            : draft.customFields;
    return { ...draft, id: stored?.id, read: stored?.read, customFields };
}

export function isSharedDefault(list: VariantPriceList) {
    return (
        !list.isBase && list.owner?.kind === 'GLOBAL' && list.code === sharedDefaultCode(list.currencyCode)
    );
}

export function comparePrices(a: VariantPriceList, b: VariantPriceList) {
    const rank = (list: VariantPriceList) => (isSharedDefault(list) ? 0 : list.isBase ? 1 : 2);
    return (
        a.currencyCode.localeCompare(b.currencyCode) ||
        rank(a) - rank(b) ||
        b.priority - a.priority ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id)
    );
}

export function priceValue(entry: VariantPriceEntry, precision: number) {
    if (entry.type === 'PERCENTAGE_DISCOUNT') {
        return entry.percentage?.toString() ?? '';
    }
    return entry.price == null ? '' : formatMoneyInputValue(entry.price, precision);
}

// MoneyInput normalizes an empty string to zero. A blank draft must stay invalid until
// the operator enters an amount or explicitly removes the entry.
export function parsePrice(row: PriceRow, precision: number, toMinorUnits: (price: number) => number) {
    const value = row.value.replace(',', '.');
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(value)) {
        return undefined;
    }
    const amount = Number(value);
    if (row.type === 'PERCENTAGE_DISCOUNT') {
        return amount > 0 && amount <= 100 ? amount : undefined;
    }
    const minor = toMinorUnits(amount);
    return (value.split('.')[1]?.length ?? 0) <= precision && Number.isSafeInteger(minor) ? minor : undefined;
}

export function validQuantity(quantity: number) {
    return Number.isInteger(quantity) && quantity > 0 && quantity <= MAX_QUANTITY;
}

/** Base and global lists set the prices that a percentage applies to, so they take fixed prices only. */
export function allowsPercentage(list: VariantPriceList) {
    return priceListFieldRules({ ownerKind: list.owner?.kind, isBase: list.isBase }).percentageEntries;
}

/** A Seller may also price a Store product it lists. Don't assume that listing exists. */
export function canPriceProduct(
    list: VariantPriceList,
    product: PriceListOwner | null | undefined,
    stores?: PriceStores,
) {
    if (!list.owner || !product) {
        return false;
    }
    if (product.kind === 'STORE' && list.owner.kind === 'SELLER') {
        return !!stores?.items.some(item =>
            item.sellerListings.some(offer => offer.sellerId === list.owner?.sellerId),
        );
    }
    return (
        product.kind === 'GLOBAL' ||
        (product.kind === list.owner.kind &&
            (product.kind === 'STORE'
                ? product.storeId === list.owner.storeId
                : product.sellerId === list.owner.sellerId))
    );
}

export function readableList(list: VariantPriceList, scope: DashboardScope | undefined) {
    if (!scope || !list.owner) {
        return false;
    }
    return (
        scope.kind === 'GLOBAL' ||
        (scope.kind === 'STORE' && list.owner.kind === 'GLOBAL') ||
        canEditPriceList(list.owner, scope, false)
    );
}

/** The permissions that let a role change price lists and their entries. */
export const PRICE_LIST_PERMISSIONS = ['UpdateCatalog', 'UpdatePriceList'];

export interface PriceAccess {
    product: PriceListOwner | null | undefined;
    scope: DashboardScope | undefined;
    globalLists: boolean;
    updateLists: boolean;
    globalProducts: boolean;
    updateProducts: boolean;
}

/**
 * The legacy form field (`prices.<index>.price`) of each price that ProductVariant.prices
 * returns, for input components that extensions register for it. BasePriceService.getPrices
 * reads the quantity-one fixed prices of the product owner's lists in a global context, and
 * of the active Store's or Seller's base lists in a scoped one. A ProductVariantPrice has no
 * list id, so a row maps only when it is the one stored candidate in its currency and the
 * currency appears once in `prices`.
 */
export function variantPriceFields(
    rows: PriceRow[],
    prices: readonly { currencyCode: string }[] | undefined,
    owner: PriceListOwner | null | undefined,
) {
    const fields = new Map<string, string>();
    if (!prices || !owner) {
        return fields;
    }
    const candidates = rows.filter(({ id, list, minQuantity, type }) => {
        if (!id || minQuantity !== 1 || type !== 'FIXED_PRICE') {
            return false;
        }
        if (owner.kind === 'GLOBAL') {
            return isSharedDefault(list);
        }
        const scope = {
            kind: owner.kind,
            storeId: owner.storeId ?? undefined,
            sellerId: owner.sellerId ?? undefined,
        };
        return list.isBase && canEditPriceList(list.owner, scope, false);
    });
    prices.forEach(({ currencyCode }, index) => {
        const matches = candidates.filter(row => row.list.currencyCode === currencyCode);
        const unique = prices.filter(price => price.currencyCode === currencyCode).length === 1;
        if (matches.length === 1 && unique) {
            fields.set(priceKey(matches[0]), `prices.${index}.price`);
        }
    });
    return fields;
}

/**
 * Where a write of this price goes, if the role may make it. Keep in sync with the server:
 * PriceListService.getEditableOrThrow and assertVariantsAllowed guard list writes, and
 * ProductVariantService.updateSingle with BasePriceService.getPriceOwner decides the owner
 * of a price that the variant mutation writes.
 */
export function priceTarget(list: VariantPriceList, quantity: number, access: PriceAccess) {
    const { owner } = list;
    if (!owner) {
        return;
    }
    if (access.globalLists) {
        return { kind: 'list', scope: { kind: 'GLOBAL' } } as const;
    }
    const local = canEditPriceList(owner, access.scope, false);
    if (local && access.updateLists && access.scope) {
        return { kind: 'list', scope: access.scope } as const;
    }
    if (
        quantity !== 1 ||
        (!list.isBase && !isSharedDefault(list)) ||
        !canPriceProduct(list, access.product)
    ) {
        return;
    }
    // On a global product the variant mutation targets a Store or the global
    // default, even if a Seller also has an offer for this product.
    if (owner.kind === 'SELLER' && access.product?.kind !== 'SELLER') {
        return;
    }
    if (access.globalProducts || (local && access.updateProducts)) {
        const scope = {
            kind: owner.kind,
            storeId: owner.storeId ?? undefined,
            sellerId: owner.sellerId ?? undefined,
        };
        return { kind: 'variant', scope } as const;
    }
}

export function marketReach(
    list: VariantPriceList,
    stores: PriceStores | undefined,
    global: boolean,
    rows: PriceRow[] = [],
) {
    const owner = list.owner;
    const copies = new Set(
        isSharedDefault(list)
            ? rows.flatMap(row =>
                  row.list.isBase &&
                  row.minQuantity === 1 &&
                  row.list.currencyCode === list.currencyCode &&
                  !row.remove &&
                  row.list.owner?.storeId
                      ? [row.list.owner.storeId]
                      : [],
              )
            : [],
    );
    const visible =
        stores?.items.flatMap(({ store, status, sellerListings }) => {
            if (owner?.kind === 'SELLER') {
                return sellerListings.some(
                    offer => offer.status === 'APPROVED' && offer.sellerId === owner.sellerId,
                )
                    ? [store]
                    : [];
            }
            return status === 'LISTED' &&
                !copies.has(store.id) &&
                (owner?.kind === 'GLOBAL' || owner?.storeId === store.id)
                ? [store]
                : [];
        }) ?? [];
    const reached = visible.flatMap(store =>
        store.markets.items
            .filter(
                market =>
                    market.currencyCode === list.currencyCode &&
                    (!list.marketIds.length || list.marketIds.includes(market.id)),
            )
            .map(market => ({
                market,
                name: visible.length > 1 ? `${store.code} · ${market.code}` : market.code,
            })),
    );
    const markets = reached.map(({ market }) => market);
    const names = reached.map(({ name }) => name);
    // The Market query reads one page of Stores and of each Store's Markets. Without a
    // Market filter, the reach is complete only when every page was read in full.
    const complete = list.marketIds.length
        ? names.length === list.marketIds.length
        : visible.length > 0 &&
          visible.every(store => store.markets.items.length === store.markets.totalItems) &&
          (owner?.kind === 'STORE' || (global && stores?.items.length === stores?.totalItems));
    return { markets, names, complete };
}

export type MarketReach = ReturnType<typeof marketReach>;

/**
 * Whether the list's prices include tax. A list without its own setting follows each Market's,
 * which is known only when the reach is complete and its Markets agree.
 */
export function taxBasis(list: VariantPriceList, reach: MarketReach) {
    if (list.pricesIncludeTax != null) {
        return list.pricesIncludeTax;
    }
    const [first, ...others] = reach.markets;
    if (
        reach.complete &&
        first &&
        others.every(market => market.pricesIncludeTax === first.pricesIncludeTax)
    ) {
        return first.pricesIncludeTax;
    }
}

/**
 * The Market of a gross estimate for this price: the active Market, when it is the only Market the
 * price reaches and the reach is complete. Any other price could apply one Market's tax rate to
 * another Market.
 */
export function estimateMarket<M extends { id: string; currencyCode: string }>(
    row: PriceRow,
    reach: MarketReach,
    activeMarket: M | undefined,
) {
    const { list } = row;
    if (
        !activeMarket ||
        row.remove ||
        row.type !== 'FIXED_PRICE' ||
        row.minQuantity !== 1 ||
        !list.isBase ||
        !list.enabled ||
        list.validFrom ||
        list.validUntil ||
        list.owner?.kind !== 'STORE' ||
        !reach.complete ||
        reach.markets.length !== 1
    ) {
        return;
    }
    const [market] = reach.markets;
    if (market.id === activeMarket.id && market.currencyCode === list.currencyCode) {
        return activeMarket;
    }
}

// A migration or retired currency can leave a Store base list behind. A
// positive currency match is needed before we suggest filling a gap.
export function needsBasePrice(list: VariantPriceList, stores: PriceStores | undefined) {
    return list.isBase && marketReach(list, stores, false).names.length > 0;
}

export function inheritedPrice(list: VariantPriceList, rows: PriceRow[]) {
    if (!list.isBase || list.owner?.kind !== 'STORE') {
        return;
    }
    // Keep in sync with BasePriceService.getPrices, which falls back to the global default
    // list by its reserved code. Other public lists may change a buyer's price but never
    // supply this default.
    return rows.find(
        row =>
            row.minQuantity === 1 &&
            !row.remove &&
            row.list.currencyCode === list.currencyCode &&
            isSharedDefault(row.list) &&
            row.list.enabled &&
            !row.list.marketIds.length &&
            !row.list.validFrom &&
            !row.list.validUntil,
    );
}
