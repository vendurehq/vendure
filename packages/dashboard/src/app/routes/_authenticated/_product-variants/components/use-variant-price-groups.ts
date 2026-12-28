import { usePermissions } from '@/vdb/hooks/use-permissions.js';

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
import { MAX_PLAIN_STORES } from '../utils/store-rows.js';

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
        groups.push({ list, indexes: own, reach, missing: withoutPrice && !inherits });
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

/**
 * The groups to show at first when many Stores have prices: the missing ones, those the operator
 * is changing, and those that are not a Store's own regular price, such as the shared default or a
 * wholesale list. Regular prices fill the places left, up to {@link MAX_PLAIN_STORES} rows.
 */
export function groupsToShowFirst(
    groups: VariantPriceGroup[],
    rows: PriceRow[],
    failed: ReadonlyMap<string, string>,
) {
    const unusual = new Set(
        groups.filter(
            ({ list, indexes, missing }) =>
                missing ||
                !list.isBase ||
                list.owner?.kind !== 'STORE' ||
                indexes.length > 1 ||
                indexes.some(
                    index => !rows[index].id || rows[index].remove || failed.has(priceKey(rows[index])),
                ),
        ),
    );
    const regular = groups
        .filter(group => !unusual.has(group))
        .slice(0, Math.max(0, MAX_PLAIN_STORES - unusual.size));
    return groups.filter(group => unusual.has(group) || regular.includes(group));
}

/** What the prices card of the variant page shows, read from the price editor's own queries. */
export function useVariantPriceGroups(editor: VariantPriceEditor) {
    const { hasGlobalPermissions } = usePermissions();
    const { context, rows, access } = editor;
    const options = usePriceOptions(context);
    const stores = context.stores.data;
    const { groups, inheriting } = groupVariantPrices({
        rows,
        lists: options.lists,
        product: access.product,
        stores,
        global: hasGlobalPermissions(['ReadCatalog', 'ReadProduct']),
    });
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
    return {
        options,
        groups,
        inheriting,
        severalStores: (stores?.totalItems ?? 0) > 1,
        manyStores: (stores?.totalItems ?? 0) > MAX_PLAIN_STORES,
        /**
         * The Market of a shop with one Store, one Market and at most one price for the variant.
         * Such a shop sees one price field: there is nothing to compare or to tell apart.
         */
        onlyMarket: complete && plain ? onlyMarket : undefined,
    };
}
