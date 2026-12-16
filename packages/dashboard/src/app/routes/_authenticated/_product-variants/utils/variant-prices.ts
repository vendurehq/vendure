import { formatMoneyInputValue } from '@/vdb/components/data-input/money-input-utils.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';

import type {
    PriceStores,
    VariantPriceEntry,
    VariantPriceList,
} from '../../_price-lists/hooks/use-variant-price-lists.js';
import {
    canEditPriceList,
    GLOBAL_DEFAULT_CODE_PREFIX,
    type PriceListOwner,
} from '../../_price-lists/utils/price-list-input.js';

export interface PriceRow {
    list: VariantPriceList;
    id?: string;
    minQuantity: number;
    type: VariantPriceEntry['type'];
    value: string;
    customFields?: Record<string, unknown>;
    remove?: boolean;
}

export function priceKey(row: PriceRow) {
    return `${row.list.id}:${row.minQuantity}`;
}

export function isSharedDefault(list: VariantPriceList) {
    return (
        !list.isBase &&
        list.owner?.kind === 'GLOBAL' &&
        list.code === GLOBAL_DEFAULT_CODE_PREFIX + list.currencyCode.toLowerCase()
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

export interface PriceAccess {
    product: PriceListOwner | null | undefined;
    scope: DashboardScope | undefined;
    globalLists: boolean;
    updateLists: boolean;
    globalProducts: boolean;
    updateProducts: boolean;
}

/** The variant mutation is a fallback for product editors without price-list permissions.
 * Only the owner's fixed, quantity-one base price can be addressed through it. */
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
    const names = visible.flatMap(store =>
        store.markets.items
            .filter(
                market =>
                    market.currencyCode === list.currencyCode &&
                    (!list.marketIds.length || list.marketIds.includes(market.id)),
            )
            .map(market => (visible.length > 1 ? `${store.code} · ${market.code}` : market.code)),
    );
    const complete = list.marketIds.length
        ? names.length === list.marketIds.length
        : visible.length > 0 &&
          visible.every(store => store.markets.items.length === store.markets.totalItems) &&
          (owner?.kind === 'STORE' || (global && stores?.items.length === stores?.totalItems));
    return { names, complete };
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
    // BasePriceService.getPrices uses the reserved code for the catalog fallback.
    // Other public lists may affect a buyer's price but never supply this default.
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
