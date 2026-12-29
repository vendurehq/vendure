import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useState } from 'react';

import type { VariantPriceEditor } from '../../../../common/prices/use-variant-price-editor.js';
import {
    usePriceOptions,
    type PriceStores,
    type VariantPriceList,
} from '../../../../common/prices/use-variant-price-lists.js';
import {
    canPriceProduct,
    comparePrices,
    inheritedPrice,
    isSharedDefault,
    marketReach,
    needsBasePrice,
    priceKey,
    type MarketReach,
    type PriceRow,
} from '../../../../common/prices/variant-prices.js';
import { hasSeveralStores, MAX_PLAIN_ROWS } from '../utils/store-rows.js';

/** A price list on the variant page, with the variant's prices in it. */
export interface VariantPriceGroup {
    list: VariantPriceList;
    /** The rows of the price editor in this list, by quantity. */
    indexes: number[];
    reach: MarketReach;
    /**
     * A Store sells the variant in this list's currency, and neither the list nor the shared
     * default has a price for it.
     */
    missing: boolean;
    /** The shared default, when every Store of the variant has its own price or no Market for it. */
    unused: boolean;
    /** What the line under the name of the list says about its reach. */
    places: ReachedPlaces;
}

/** Where a price applies, without the names that the row already shows. */
export interface ReachedPlaces {
    /** `STORES` for a list that several Stores can use, `MARKETS` for the list of one Store. */
    unit: 'STORES' | 'MARKETS';
    /** Empty when the price reaches nothing, and when the row already names the only place. */
    names: Array<{ storeCode?: string; marketCode?: string }>;
    /** How many places the price reaches, with those the names leave out. */
    total: number;
}

export interface VariantPriceGroups {
    groups: VariantPriceGroup[];
    /** The base lists of the Stores that sell the variant at the shared default price. */
    inheriting: VariantPriceList[];
}

interface GroupInput {
    rows: PriceRow[];
    /** The base lists and the lists with a list-wide adjustment. */
    lists: VariantPriceList[];
    product: VariantPriceEditor['access']['product'];
    stores: PriceStores | undefined;
    /** Whether the role reads the catalog of every Store, so that it sees the whole reach of a list. */
    global: boolean;
}

/**
 * Names the places a price reaches, and no name twice in a row of the table. The default Market of a
 * Store often has the code of the Store, which the Store column shows.
 */
function reachedPlaces(
    list: VariantPriceList,
    { markets }: MarketReach,
    stores: PriceStores | undefined,
): ReachedPlaces {
    const severalStores = hasSeveralStores(stores);
    if (severalStores && list.owner?.kind !== 'STORE') {
        const names = (stores?.items ?? []).flatMap(({ store }) => {
            const inCurrency = store.markets.items.filter(
                ({ currencyCode }) => currencyCode === list.currencyCode,
            );
            const reached = inCurrency.filter(market => markets.includes(market));
            if (!reached.length) {
                return [];
            }
            const wholeStore =
                reached.length === inCurrency.length ||
                (reached.length === 1 && reached[0].code === store.code);
            return [
                {
                    storeCode: store.code,
                    marketCode: wholeStore ? undefined : reached.map(({ code }) => code).join(' / '),
                },
            ];
        });
        return { unit: 'STORES', names, total: names.length };
    }
    const store = severalStores
        ? stores?.items.find(item => item.store.id === list.owner?.storeId)?.store
        : stores?.items[0]?.store;
    const named =
        store?.markets.totalItems === 1
            ? []
            : markets.filter(({ code }) => !severalStores || code !== store?.code);
    return { unit: 'MARKETS', names: named.map(({ code }) => ({ marketCode: code })), total: markets.length };
}

/**
 * The shared default that no Store takes: each Store has a price of its own, or no Market in this
 * currency. A Store that does not list the variant only counts when none does.
 */
function isUnusedDefault(list: VariantPriceList, rows: PriceRow[], stores: PriceStores | undefined) {
    if (!isSharedDefault(list) || !stores || stores.items.length < stores.totalItems) {
        return false;
    }
    const selling = stores.items.filter(({ status }) => status !== 'NOT_LISTED');
    return (selling.length ? selling : stores.items).every(({ store }) => {
        const { items, totalItems } = store.markets;
        const hasOwnPrice = rows.some(
            row =>
                row.list.isBase &&
                row.list.owner?.storeId === store.id &&
                row.list.currencyCode === list.currencyCode &&
                row.minQuantity === 1 &&
                !row.remove,
        );
        return (
            hasOwnPrice ||
            (items.length === totalItems &&
                !items.some(({ currencyCode }) => currencyCode === list.currencyCode))
        );
    });
}

/**
 * The price lists the page shows: those with a price for the variant, those with a list-wide
 * adjustment, and the base list of a Store that sells the variant without any price. A Store that
 * takes the shared default price has no entry of its own: the default names its Markets.
 */
export function groupVariantPrices({ rows, lists, product, stores, global }: GroupInput): VariantPriceGroups {
    const listed = new Set(stores?.items.filter(item => item.status === 'LISTED').map(item => item.store.id));
    const byId = new Map(
        lists
            .filter(
                list =>
                    canPriceProduct(list, product, stores) &&
                    (list.isBase
                        ? needsBasePrice(list, stores)
                        : list.owner?.kind !== 'STORE' || listed.has(list.owner.storeId!)),
            )
            .map(list => [list.id, list]),
    );
    const indexes = new Map<string, number[]>();
    rows.forEach(({ list }, index) => {
        byId.set(list.id, list);
        indexes.set(list.id, [...(indexes.get(list.id) ?? []), index]);
    });
    const groups: VariantPriceGroup[] = [];
    const inheriting: VariantPriceList[] = [];
    for (const list of [...byId.values()].sort(comparePrices)) {
        const own = (indexes.get(list.id) ?? []).sort((a, b) => rows[a].minQuantity - rows[b].minQuantity);
        const reach = marketReach(list, stores, global, rows);
        const withoutPrice =
            list.isBase && reach.names.length > 0 && !own.some(index => rows[index].minQuantity === 1);
        const inherits = withoutPrice && !!inheritedPrice(list, rows);
        if (inherits) {
            inheriting.push(list);
            if (!own.length) {
                continue;
            }
        }
        groups.push({
            list,
            indexes: own,
            reach,
            missing: withoutPrice && !inherits,
            unused: isUnusedDefault(list, rows, stores),
            places: reachedPlaces(list, reach, stores),
        });
    }
    return { groups, inheriting };
}

/** A list without rules of its own: its price is what every buyer pays, today and tomorrow. */
function isPlainPrice(list: VariantPriceList) {
    return (
        (list.isBase || isSharedDefault(list)) &&
        list.enabled &&
        !list.validFrom &&
        !list.validUntil &&
        list.percentageAdjustment == null &&
        !list.marketIds.length &&
        list.targets.length === 1 &&
        list.targets[0].type === 'public'
    );
}

/** The one Market of a shop with one Store, or undefined when there are more or none. */
function getOnlyMarket(stores: PriceStores | undefined) {
    const store = stores?.totalItems === 1 ? stores.items[0]?.store : undefined;
    return store?.markets.totalItems === 1 ? store.markets.items[0] : undefined;
}

/** Leaves out the shared default when nobody pays it, unless the operator is changing it. */
function withoutUnused(groups: VariantPriceGroup[], changed: ReadonlySet<number>) {
    const used = groups.filter(({ unused, indexes }) => !unused || indexes.some(index => changed.has(index)));
    return used.length ? used : groups;
}

/**
 * The groups to show before the operator asks for the others: all but a shared default that nobody
 * pays. When many Stores have prices, the missing ones, those the operator is changing, and those
 * that are not a Store's own regular price, such as a wholesale list, come first. Regular prices
 * fill the places left, up to {@link MAX_PLAIN_ROWS} rows.
 */
export function groupsToShowFirst(
    groups: VariantPriceGroup[],
    changed: ReadonlySet<number>,
    manyStores: boolean,
) {
    const used = withoutUnused(groups, changed);
    if (!manyStores) {
        return used;
    }
    const unusual = new Set(
        used.filter(
            ({ list, indexes, missing }) =>
                missing ||
                !list.isBase ||
                list.owner?.kind !== 'STORE' ||
                indexes.length > 1 ||
                indexes.some(index => changed.has(index)),
        ),
    );
    const regular = used
        .filter(group => !unusual.has(group))
        .slice(0, Math.max(0, MAX_PLAIN_ROWS - unusual.size));
    return used.filter(group => unusual.has(group) || regular.includes(group));
}

/** The rows that are new, edited, about to be removed or refused by the last save. */
function changedRows({ rows, failed, amount }: VariantPriceEditor): ReadonlySet<number> {
    return new Set(
        rows.flatMap((row, index) => {
            const stored = row.read?.type === 'PERCENTAGE_DISCOUNT' ? row.read.percentage : row.read?.price;
            const changed =
                !row.id || row.remove || failed.has(priceKey(row)) || (row.read && amount(row) !== stored);
            return changed ? [index] : [];
        }),
    );
}

/** What the prices card of the variant page shows, read from the price editor's own queries. */
export function useVariantPriceGroups(editor: VariantPriceEditor) {
    const { hasGlobalPermissions } = usePermissions();
    const { context, rows, access } = editor;
    const options = usePriceOptions(context);
    const stores = context.stores.data;
    const changed = changedRows(editor);
    const grouped = groupVariantPrices({
        rows,
        lists: options.lists,
        product: access.product,
        stores,
        global: hasGlobalPermissions(['ReadCatalog', 'ReadProduct']),
    });
    // A shop with one Store shares no price, so a default that it does not use says nothing there.
    const groups = stores?.totalItems === 1 ? withoutUnused(grouped.groups, changed) : grouped.groups;
    const onlyMarket = getOnlyMarket(stores);
    const [group] = groups;
    const complete =
        !context.stores.isError && !context.entries.isError && !options.isError && !options.hasNextPage;
    const plain =
        groups.length <= 1 &&
        (!group ||
            (isPlainPrice(group.list) &&
                (group.missing ? !group.indexes.length : group.indexes.length === 1) &&
                group.indexes.every(
                    index => rows[index].minQuantity === 1 && rows[index].type === 'FIXED_PRICE',
                )));
    const small = complete && plain && !!onlyMarket;
    const [smallAsSaved, setSmallAsSaved] = useState(small);
    if (!editor.isDirty && smallAsSaved !== small) {
        setSmallAsSaved(small);
    }
    // The editor takes over the prices of another variant or scope one render after they arrive.
    const isFilling =
        editor.changedScope && !!context.entries.data && !context.entries.isError && !editor.isDirty;
    return {
        options,
        groups,
        inheriting: grouped.inheriting,
        /** The prices and the price lists have loaded or failed, or this role does not read them. */
        settled: context.settled && !options.isLoading && !isFilling,
        /** The rows of the price editor that the operator is changing, by index. */
        changed,
        severalStores: hasSeveralStores(stores),
        manyStores: (stores?.totalItems ?? 0) > MAX_PLAIN_ROWS,
        /**
         * The Market of a shop with one Store, one Market and at most one price for the variant.
         * Such a shop sees one price field: there is nothing to compare or to tell apart.
         */
        onlyMarket: small ? onlyMarket : undefined,
        /**
         * Whether the saved prices are those of such a shop. A draft, such as a price for a second
         * quantity, does not change this, so that the card stays the same around the fields in use.
         */
        isSmallShop: smallAsSaved,
    };
}
