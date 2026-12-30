import type { ResultOf } from '@/vdb/graphql/graphql.js';

import type { homeStoreSummariesDocument } from './store-overview.graphql.js';

/** The orders of a Store in the period of Home, as the server sums them up. */
export type StoreSummary = ResultOf<typeof homeStoreSummariesDocument>['dashboardStoreSummaries'][number];

/** What a row of the table needs to know about its Store. */
export type OverviewStore = StoreSummary['store'];

type Revenue = StoreSummary['revenue'];

/** With more Stores than this, the others wait behind a search or "Show all". */
export const MAX_PLAIN_STORES = 6;

/**
 * The Stores to show first when there are too many to show them all: those with the most orders,
 * then the first ones of the shop. The Stores in `keep` always show, after the others: the Store
 * which Home shows below the table, and the ones it showed before, so no row goes away on a click.
 */
export function getFirstStores(input: {
    /** Those with the most orders in the period, in this order. */
    topStores: readonly OverviewStore[];
    stores: readonly OverviewStore[];
    keep: readonly OverviewStore[];
}): OverviewStore[] {
    const { topStores, stores, keep } = input;
    const first = distinctStores([...topStores, ...stores]).slice(0, MAX_PLAIN_STORES);
    return distinctStores([...first, ...keep]);
}

const distinctStores = (stores: readonly OverviewStore[]) =>
    stores.filter(({ id }, index) => stores.findIndex(store => store.id === id) === index);

/**
 * The revenue of a Store as amounts to show, never added up: a Store can sell in several currencies.
 * The one of its default Market comes first. Without orders it is the only one, with a zero.
 */
export function getRevenueAmounts({ store, revenue }: Pick<StoreSummary, 'store' | 'revenue'>): Revenue {
    const { currencyCode } = store.defaultMarket;
    if (revenue.length === 0) {
        return [{ currencyCode, totalWithTax: 0 }];
    }
    const isDefault = (amount: Revenue[number]) => amount.currencyCode === currencyCode;
    return [...revenue.filter(isDefault), ...revenue.filter(amount => !isDefault(amount))];
}
