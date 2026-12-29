import { addCustomFields } from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { graphql, type ResultOf } from '@/vdb/graphql/graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { getScopeHeaders, getScopeKey } from '@/vdb/utils/scope.js';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { uiConfig } from 'virtual:vendure-ui-config';

import {
    priceListFragment,
    priceListListDocument,
    priceListSalesChannelsDocument,
} from '../../routes/_authenticated/_price-lists/price-lists.graphql.js';

const entryFragment = graphql(
    `
        fragment VariantPriceEntry on PriceListEntry {
            id
            updatedAt
            type
            price
            percentage
            minQuantity
            customFields
            priceList {
                ...PriceListFields
            }
        }
    `,
    [priceListFragment],
);

const entriesDocument = graphql(
    `
        query VariantPrices($id: ID!, $options: PriceListEntryListOptions) {
            productVariant(id: $id) {
                id
                priceListEntries(options: $options) {
                    items {
                        ...VariantPriceEntry
                    }
                    totalItems
                }
            }
        }
    `,
    [entryFragment],
);

/** The most Stores of a variant that one request reads. */
export const VARIANT_STORES_PAGE_SIZE = 100;

// One page of Stores, and of 12 Markets in each. marketReach compares both totals with
// the pages it got, and shows the reach of a list without a Market filter as unknown when
// a page is short.
const marketsDocument = graphql(`
    query VariantPriceMarkets($id: ID!, $stores: Int!) {
        productVariantStoreListings(productVariantId: $id, options: { take: $stores }) {
            totalItems
            items {
                status
                sellerListings {
                    sellerId
                    status
                }
                store {
                    id
                    code
                    trackInventory
                    outOfStockThreshold
                    markets(options: { take: 12, sort: { code: ASC } }) {
                        totalItems
                        items {
                            id
                            code
                            currencyCode
                            pricesIncludeTax
                        }
                    }
                }
            }
        }
    }
`);

export type VariantPriceList = ResultOf<typeof priceListFragment>;
export type VariantPriceEntry = ResultOf<typeof entryFragment>;
type StoreListings = ResultOf<typeof marketsDocument>['productVariantStoreListings'];
type StoreListing = StoreListings['items'][number];
/** What the prices need of the Stores. Their stock settings are for the stock of the variant page. */
export type PriceStores = Omit<StoreListings, 'items'> & {
    items: Array<
        Omit<StoreListing, 'store'> & {
            store: Omit<StoreListing['store'], 'trackInventory' | 'outOfStockThreshold'>;
        }
    >;
};

const groupsDocument = graphql(`
    query VariantPriceGroups($options: CustomerGroupListOptions) {
        customerGroups(options: $options) {
            items {
                id
                name
            }
        }
    }
`);

// The Dashboard defaults to keepPreviousData. Disable it on these queries so a
// different variant, scope or list search cannot show the previous results.
export const noPreviousData = { placeholderData: undefined };

// Resolve only the audience ids in view. Keep the ids when the role cannot
// read those records. Individual customers' details stay on the list page.
export function usePriceAudiences(
    context: Pick<ReturnType<typeof useVariantPriceLists>, 'scope'> & { listKey: readonly unknown[] },
    lists: VariantPriceList[],
) {
    const { hasPermissions } = usePermissions();
    const { scope } = context;
    const headers = scope?.kind === 'GLOBAL' ? WITHOUT_SCOPE_HEADERS : getScopeHeaders(scope, uiConfig.api);
    const targets = lists.flatMap(list => list.targets);
    const ids = (kind: string) =>
        [
            ...new Set(
                targets.flatMap(target => (target.type === kind && target.targetId ? [target.targetId] : [])),
            ),
        ].slice(0, 50);
    const groups = ids('customerGroup');
    const channels = ids('salesChannel');
    const key = ['variantPriceAudiences', ...context.listKey, getScopeKey(scope)];
    const groupNames = useQuery({
        queryKey: [...key, 'groups', groups],
        enabled: !!scope && !!groups.length && hasPermissions(['ReadCustomer', 'ReadCustomerGroup']),
        queryFn: async () =>
            (
                await api.query(
                    groupsDocument,
                    {
                        options: { take: groups.length, filter: { id: { in: groups } } },
                    },
                    headers,
                )
            ).customerGroups.items,
        ...noPreviousData,
    });
    const channelNames = useQuery({
        queryKey: [...key, 'channels', channels],
        enabled: !!scope && !!channels.length && hasPermissions(['ReadSettings', 'ReadSalesChannel']),
        queryFn: async () =>
            (
                await api.query(
                    priceListSalesChannelsDocument,
                    {
                        options: { take: channels.length, filter: { id: { in: channels } } },
                    },
                    headers,
                )
            ).salesChannels.items,
        ...noPreviousData,
    });
    return {
        groups: new Map(groupNames.data?.map(item => [item.id, item.name])),
        channels: new Map(channelNames.data?.map(item => [item.id, item.code])),
    };
}

export function variantPriceListEntriesQueryKey(productVariantId: string | undefined) {
    return ['variantPriceListEntries', productVariantId];
}

export async function loadVariantPrices(id: string, headers: HeadersInit) {
    const document = addCustomFields(entriesDocument, { includeNestedFragments: ['VariantPriceEntry'] });
    const entries: VariantPriceEntry[] = [];
    const seen = new Set<string>();
    // The server adds the entry id as a tie-breaker, including across quantity breaks.
    for (;;) {
        const { productVariant } = await api.query(
            document,
            { id, options: { skip: entries.length, take: 50 } },
            headers,
        );
        const page = productVariant?.priceListEntries;
        if (!page || (!page.items.length && entries.length < page.totalItems)) {
            throw new Error('Incomplete variant price list');
        }
        for (const entry of page.items) {
            if (seen.has(entry.id) || entries.length >= page.totalItems) {
                throw new Error('Variant prices changed during pagination');
            }
            seen.add(entry.id);
            entries.push(entry);
        }
        if (entries.length === page.totalItems) {
            return entries;
        }
    }
}

export function useVariantPriceLists(productVariantId: string | undefined) {
    const { user, scopes } = useAuth();
    const { scope, store, market, isGlobal, isLoading } = useScope();
    const { hasGlobalPermissions, hasPermissions, permissionsLoaded } = usePermissions();
    // Global access to some unrelated setting does not grant global product access.
    const global = hasGlobalPermissions(['ReadProduct', 'ReadCatalog']);
    const readScope = global ? { kind: 'GLOBAL' as const } : scope;
    const headers =
        readScope?.kind === 'GLOBAL' ? WITHOUT_SCOPE_HEADERS : getScopeHeaders(readScope, uiConfig.api);
    const identity = [user?.id, scopes, getScopeKey(readScope)];
    const enabled =
        !!productVariantId &&
        !isLoading &&
        permissionsLoaded &&
        !!readScope &&
        (global || hasPermissions(['ReadProduct', 'ReadCatalog']));
    const entries = useQuery({
        queryKey: [...variantPriceListEntriesQueryKey(productVariantId), ...identity],
        queryFn: () => loadVariantPrices(productVariantId!, headers),
        enabled,
        ...noPreviousData,
    });
    const stores = useQuery({
        // Starts like the query of the Store listings, so listing, pausing or unlisting refreshes it.
        queryKey: ['productVariantStoreListings', productVariantId, 'markets', ...identity],
        queryFn: async () =>
            (
                await api.query(
                    marketsDocument,
                    { id: productVariantId!, stores: VARIANT_STORES_PAGE_SIZE },
                    headers,
                )
            ).productVariantStoreListings,
        enabled,
        ...noPreviousData,
    });
    const readLists = ['ReadCatalog', 'ReadPriceList'];
    const globalLists = global && hasGlobalPermissions(readLists);
    return {
        entries,
        stores,
        // The entries and Markets have loaded or failed, or this role does not read them.
        settled: !isLoading && permissionsLoaded && !entries.isLoading && !stores.isLoading,
        scope,
        isGlobal,
        scopeLoading: isLoading,
        activeMarket:
            !isLoading &&
            scope?.kind === 'STORE' &&
            store?.id === scope.storeId &&
            (!scope.marketCode || scope.marketCode === market?.code)
                ? market
                : undefined,
        canReadLists: globalLists || hasPermissions(readLists),
        listHeaders:
            globalLists || scope?.kind === 'GLOBAL'
                ? WITHOUT_SCOPE_HEADERS
                : getScopeHeaders(scope, uiConfig.api),
        listKey: ['variantPriceOptions', ...identity, globalLists ? 'GLOBAL' : getScopeKey(scope)],
    };
}

/** Only base prices and list-wide rules belong on the page before Add price is opened. */
export function usePriceOptions(
    context: ReturnType<typeof useVariantPriceLists>,
    search?: string,
    enabled = true,
) {
    const query = useInfiniteQuery({
        queryKey: [...context.listKey, search ?? null],
        initialPageParam: 0,
        queryFn: async ({ pageParam }) => {
            const filter =
                search === undefined
                    ? { _or: [{ isBase: { eq: true } }, { percentageAdjustment: { isNull: false } }] }
                    : search
                      ? { _or: [{ name: { contains: search } }, { code: { contains: search } }] }
                      : undefined;
            const options = {
                filter,
                skip: pageParam,
                take: 50,
                sort: { isBase: 'DESC', id: 'ASC' },
            } as const;
            return (await api.query(priceListListDocument, { options }, context.listHeaders)).priceLists;
        },
        enabled: enabled && context.canReadLists && !!context.entries.data,
        ...noPreviousData,
        getNextPageParam: (last, pages) => {
            const skip = pages.reduce((sum, page) => sum + page.items.length, 0);
            return last.items.length && skip < last.totalItems ? skip : undefined;
        },
    });
    return { ...query, lists: query.data?.pages.flatMap(page => page.items) ?? [] };
}

/**
 * Whether every read that the price editor draws from has finished, or will not run for this
 * role. The variant page waits for it, so the Price and tax card does not grow under the
 * operator, and move the cards below it, when the prices arrive.
 */
export function useVariantPricesSettled(productVariantId: string | undefined) {
    const context = useVariantPriceLists(productVariantId);
    const options = usePriceOptions(context);
    return !productVariantId || (context.settled && !options.isLoading);
}
