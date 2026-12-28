import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import type { ResultOf, VariablesOf } from '@/vdb/graphql/graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { getApiErrorCode } from '@/vdb/utils/api-error.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import { getScopeHeaders, getScopeKey } from '@/vdb/utils/scope.js';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

import { marketPriceListCodes } from '../../../../common/prices/market-price/dedicated-list.js';
import {
    canOpenPriceEditor,
    canSearch,
    PRICE_EDITOR_PAGE_SIZE,
    sourceParam,
    type PriceEditorFilter,
    type PriceEditorSource,
} from '../../../../common/prices/price-editor-search.js';
import { sharedDefaultCode } from '../../../../common/prices/price-list-input.js';
import { noPreviousData, type VariantPriceList } from '../../../../common/prices/use-variant-price-lists.js';
import { isSharedDefault } from '../../../../common/prices/variant-prices.js';
import { missingPricesDocument } from '../../_markets/markets.graphql.js';
import {
    priceEditorListVariantsDocument,
    priceEditorStoresDocument,
    priceEditorVariantIdsDocument,
    priceEditorVariantsDocument,
} from '../components/price-editor/price-editor.graphql.js';
import { priceListDetailDocument, priceListListDocument } from '../price-lists.graphql.js';
import {
    columnReach,
    entrySourceColumns,
    listSourceColumns,
    missingSourceColumns,
    type ColumnReach,
} from '../utils/price-editor-cells.js';
import {
    FILTER_READ_SIZE,
    isStoredFilter,
    MAX_FILTERED_ENTRIES,
    MAX_FILTERED_VARIANTS,
    searchFilter,
    storedMatch,
    type StoredFilter,
} from '../utils/price-editor-filters.js';

/** The entries read per variant. A variant with more shows an error instead of a partial row. */
export const ENTRIES_PER_VARIANT = 200;

type VariantFilter = NonNullable<
    NonNullable<VariablesOf<typeof priceEditorVariantsDocument>['options']>['filter']
>;
type ListFilter = NonNullable<NonNullable<VariablesOf<typeof priceListListDocument>['options']>['filter']>;

/**
 * The scope the price editor reads in. A role with global access to products reads every Store's
 * variants. Other roles read in the scope they work in.
 */
export function usePriceEditorAccess() {
    const { scope, isLoading: scopeLoading } = useScope();
    const { hasGlobalPermissions } = usePermissions();
    // Global access to some unrelated setting does not grant global product access.
    const global = hasGlobalPermissions(['ReadProduct', 'ReadCatalog']);
    const readScope = global ? { kind: 'GLOBAL' as const } : scope;
    const headers =
        readScope?.kind === 'GLOBAL' ? WITHOUT_SCOPE_HEADERS : getScopeHeaders(readScope, uiConfig.api);
    return { scope, scopeLoading, global, readScope, headers };
}

/** The rows the editor shows of its source. */
export interface PriceEditorView {
    filter?: PriceEditorFilter;
    /** A name or SKU, for a source that `canSearch`. */
    q?: string;
    /** For Changed and Errors: the variants that hold such drafts, in the drafts' order. */
    draftedIds?: string[];
}

/**
 * The variants of a view, in the order of its source, or `page` when the source has more
 * variants than a filter reads: then the filter covers the page on screen.
 */
type Selection = { kind: 'ids'; ids: string[] } | { kind: 'page' };

/** What a filter of stored prices compares: the columns, their reach and the shared defaults. */
interface StoredColumns {
    readIds: string[];
    columns: Array<{ list: VariantPriceList; reach: ColumnReach }>;
    sharedDefaults: VariantPriceList[];
}

type VariantsResult = ResultOf<typeof priceEditorVariantsDocument>['productVariants']['items'][number];

/** A variant as the editor reads it: its entries, and whether it has more than were read. */
function editorVariant({ priceListEntries, ...variant }: VariantsResult) {
    return {
        ...variant,
        entries: priceListEntries.items,
        overflow: priceListEntries.totalItems > priceListEntries.items.length,
    };
}

/** Runs `read` on each chunk of `ids` that one request takes, one after another. */
async function inChunks<T>(ids: string[], read: (chunk: string[]) => Promise<T[]>) {
    const found: T[] = [];
    for (let start = 0; start < ids.length; start += FILTER_READ_SIZE) {
        found.push(...(await read(ids.slice(start, start + FILTER_READ_SIZE))));
    }
    return found;
}

/** What `readSelection` reads with. */
interface SelectionRead {
    source: PriceEditorSource;
    term: string | undefined;
    /** For Changed and Errors: the variants that hold such drafts. */
    draftedIds: string[] | undefined;
    stored: (StoredColumns & { filter: StoredFilter }) | undefined;
    headers: Record<string, string>;
    listHeaders: Record<string, string>;
}

/** The ids of the variants whose name or SKU contains the term, in the order of `ids`. */
async function searched(ids: string[], term: string, headers: Record<string, string>) {
    const found = new Set(
        await inChunks(ids, async chunk => {
            const { productVariants } = await api.query(
                priceEditorVariantIdsDocument,
                {
                    options: {
                        filter: { _and: [{ id: { in: chunk } }, searchFilter(term)] },
                        take: chunk.length,
                    },
                },
                headers,
            );
            return productVariants.items.map(item => item.id);
        }),
    );
    return ids.filter(id => found.has(id));
}

/**
 * The ids of every variant of the source, in its order, or undefined when the source has more
 * than `MAX_FILTERED_VARIANTS`, or a price list more than `MAX_FILTERED_ENTRIES` entries.
 * Selected products are searched as they are read.
 */
async function sourceVariantIds({
    source,
    term,
    headers,
    listHeaders,
}: SelectionRead): Promise<string[] | undefined> {
    if (source.kind === 'variants') {
        return term ? searched(source.ids, term, headers) : source.ids;
    }
    const ids = new Set<string>();
    // A list is read by its entries, one per tier, so its limit counts entries.
    const limit = source.kind === 'list' ? MAX_FILTERED_ENTRIES : MAX_FILTERED_VARIANTS;
    for (let skip = 0; ; skip += FILTER_READ_SIZE) {
        const options = { skip, take: FILTER_READ_SIZE };
        let total: number;
        if (source.kind === 'products') {
            const productsFilter = { productId: { in: source.ids } };
            const { productVariants } = await api.query(
                priceEditorVariantIdsDocument,
                {
                    options: {
                        ...options,
                        filter: term ? { _and: [productsFilter, searchFilter(term)] } : productsFilter,
                        sort: { productId: 'ASC', id: 'ASC' },
                    },
                },
                headers,
            );
            productVariants.items.forEach(item => ids.add(item.id));
            total = productVariants.totalItems;
        } else if (source.kind === 'list') {
            const { priceListEntries } = await api.query(
                priceEditorListVariantsDocument,
                {
                    priceListId: source.id,
                    options: { ...options, sort: { productVariantId: 'ASC', minQuantity: 'ASC' } },
                },
                listHeaders,
            );
            priceListEntries.items.forEach(item => ids.add(item.productVariantId));
            total = priceListEntries.totalItems;
        } else {
            const { storeReadinessMissingPrices } = await api.query(missingPricesDocument, {
                marketId: source.marketId,
                options,
            });
            storeReadinessMissingPrices.items.forEach(item => ids.add(item.id));
            total = storeReadinessMissingPrices.totalItems;
        }
        // The checks end the loop: `total` is at most `limit`, and each read moves on by one page.
        if (total > limit || ids.size > MAX_FILTERED_VARIANTS) {
            return undefined;
        }
        if (skip + FILTER_READ_SIZE >= total) {
            return [...ids];
        }
    }
}

/**
 * The variants of a filter or a search, in the order of the source. Changed and Errors read the
 * drafted variants. Missing and Overrides read the stored prices of every variant of the source
 * in the columns, or return `page` when the source is too large to read whole.
 */
async function readSelection(read: SelectionRead): Promise<Selection> {
    const { term, draftedIds, stored, headers } = read;
    const ids = draftedIds
        ? term
            ? await searched(draftedIds, term, headers)
            : draftedIds
        : await sourceVariantIds(read);
    if (!ids) {
        return { kind: 'page' };
    }
    if (!stored) {
        return { kind: 'ids', ids };
    }
    const matched = new Set(
        await inChunks(ids, async chunk => {
            const { productVariants } = await api.query(
                priceEditorVariantsDocument,
                {
                    options: { filter: { id: { in: chunk } }, take: chunk.length },
                    entries: {
                        take: ENTRIES_PER_VARIANT,
                        filter: { priceListId: { in: stored.readIds } },
                    },
                },
                headers,
            );
            return productVariants.items
                .map(editorVariant)
                .filter(variant => storedMatch(stored.filter, variant, stored.columns, stored.sharedDefaults))
                .map(variant => variant.id);
        }),
    );
    return { kind: 'ids', ids: ids.filter(id => matched.has(id)) };
}

/**
 * Everything the price editor shows for one page of a source: the variants with their entries,
 * the lists in the columns, the shared defaults that Store base lists fall back to, and the Stores
 * and Markets that the column headers name.
 *
 * The reads run in order. The rows of a price list or of a Market's missing prices come from a
 * page of that source. The columns are the ones in the URL, or the defaults of the source. The
 * entries are read only for the columns and their shared defaults, except for selected variants or
 * products without columns in the URL: their entries in every list decide the default columns.
 */
export function usePriceEditorData(
    source: PriceEditorSource | undefined,
    columnIds: string[] | undefined,
    page: number,
    view: PriceEditorView = {},
) {
    const { user, scopes } = useAuth();
    const { scope, scopeLoading, global, readScope, headers } = usePriceEditorAccess();
    const { hasPermissions, hasGlobalPermissions, permissionsLoaded } = usePermissions();
    const globalLists = global && hasGlobalPermissions(['ReadCatalog', 'ReadPriceList']);
    const listHeaders =
        globalLists || scope?.kind === 'GLOBAL'
            ? WITHOUT_SCOPE_HEADERS
            : getScopeHeaders(scope, uiConfig.api);
    const canRead = canOpenPriceEditor(hasPermissions);
    const identity = [user?.id, scopes, getScopeKey(readScope), globalLists];
    const ready = !scopeLoading && permissionsLoaded && !!readScope && canRead && !!source;
    const key = source ? sourceParam(source) : undefined;
    const skip = (page - 1) * PRICE_EDITOR_PAGE_SIZE;
    const take = PRICE_EDITOR_PAGE_SIZE;
    // The previous page stays on screen while the next one loads, but never another source's rows.
    const sameSource = <T>(previous: T | undefined, query: { queryKey: readonly unknown[] } | undefined) =>
        query?.queryKey[1] === key ? previous : undefined;
    const term = canSearch(source) ? view.q : undefined;
    const stored = isStoredFilter(view.filter) ? view.filter : undefined;
    const drafted = view.filter === 'changed' || view.filter === 'errors';
    // A filter, or a search of selected variants, finds the ids of the view and pages them here.
    // A search of selected products alone pages on the server, as the products do.
    const selecting = !!stored || drafted || (!!term && source?.kind === 'variants');
    const searchedProducts = !!term && source?.kind === 'products';
    // The drafted variants need no read unless they are searched.
    const draftedIds = drafted && !term ? (view.draftedIds ?? []) : undefined;
    // A narrowed view takes its default columns from the source's first page, so they stay put
    // while its own pages turn.
    const narrowing = selecting || searchedProducts;
    const sourceSkip = narrowing ? 0 : skip;

    // 1. The page of variant ids of a price list or of a Market's missing prices.
    const paged = source?.kind === 'list' || source?.kind === 'missing';
    const sourcePage = useQuery({
        queryKey: ['priceEditorSource', key, page, ...identity],
        enabled: ready && paged,
        retry: false,
        placeholderData: sameSource,
        queryFn: async () => {
            if (source?.kind === 'list') {
                // The API pages a list's entries, not its variants, and a variant has one entry per
                // quantity tier. So a page can hold fewer variants than entries, and a variant whose
                // tiers cross the end of a page shows on both pages, with all its entries on each.
                const { priceListEntries } = await api.query(
                    priceEditorListVariantsDocument,
                    {
                        priceListId: source.id,
                        options: { skip, take, sort: { productVariantId: 'ASC', minQuantity: 'ASC' } },
                    },
                    listHeaders,
                );
                return {
                    variantIds: [...new Set(priceListEntries.items.map(item => item.productVariantId))],
                    totalItems: priceListEntries.totalItems,
                    market: undefined,
                };
            }
            if (source?.kind !== 'missing') {
                throw new Error('The source has no pages');
            }
            const { storeReadinessMissingPrices: result } = await api.query(missingPricesDocument, {
                marketId: source.marketId,
                options: { skip, take },
            });
            const { storeId, marketId, marketCode, currencyCode } = result;
            return {
                variantIds: result.items.map(item => item.id),
                totalItems: result.totalItems,
                market: { storeId, marketId, marketCode, currencyCode },
            };
        },
    });
    const market = sourcePage.data?.market;
    // The page of the source as it is, which also decides the default columns.
    const sourceIds =
        source?.kind === 'variants'
            ? source.ids.slice(sourceSkip, sourceSkip + take)
            : paged
              ? sourcePage.data?.variantIds
              : undefined;
    const productsFilter: VariantFilter | undefined =
        source?.kind === 'products' ? { productId: { in: source.ids } } : undefined;
    const sourceFilter: VariantFilter | undefined =
        productsFilter ?? (sourceIds?.length ? { id: { in: sourceIds } } : undefined);

    /** The variants of a filter with their entries in `priceListIds`, or in every list. */
    async function readVariants(
        filter: VariantFilter | undefined,
        order: string[] | undefined,
        priceListIds: string[] | undefined,
        from = skip,
    ) {
        const { productVariants } = await api.query(
            priceEditorVariantsDocument,
            {
                options: {
                    filter,
                    // Selected products are paged here. Every other view is already one page of ids.
                    ...(order ? {} : { skip: from, sort: { productId: 'ASC', id: 'ASC' } }),
                    take,
                },
                entries: {
                    take: ENTRIES_PER_VARIANT,
                    filter: priceListIds && { priceListId: { in: priceListIds } },
                },
            },
            headers,
        );
        const position = new Map(order?.map((id, index) => [id, index]));
        const items = productVariants.items
            .map(editorVariant)
            .sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
        return { items, totalItems: productVariants.totalItems, priceListIds, key, page };
    }
    const sourceOrder = source?.kind === 'products' ? undefined : sourceIds;

    // 2. The default columns. Those of a price list or a Market follow from the source. Those of
    // selected variants or products are the lists that hold their prices, so their rows come first.
    const fromEntries = !columnIds && (source?.kind === 'variants' || source?.kind === 'products');
    const allEntries = useQuery({
        queryKey: ['priceEditorVariants', key, narrowing ? 1 : page, 'every list', ...identity],
        enabled: ready && fromEntries && !!sourceFilter,
        retry: false,
        placeholderData: sameSource,
        queryFn: () => readVariants(sourceFilter, sourceOrder, undefined, sourceSkip),
    });
    const defaults = useQuery({
        queryKey: ['priceEditorDefaultColumns', key, market?.storeId, ...identity],
        enabled: ready && !columnIds && (source?.kind === 'list' || !!market),
        retry: false,
        ...noPreviousData,
        queryFn: async () => {
            const candidates = async (currencyCode: string, codes: string[]) =>
                (
                    await api.query(
                        priceListListDocument,
                        {
                            options: {
                                filter: {
                                    currencyCode: { eq: currencyCode },
                                    _or: [{ isBase: { eq: true } }, { code: { in: codes } }],
                                },
                                take: 100,
                            },
                        },
                        listHeaders,
                    )
                ).priceLists.items;
            if (source?.kind === 'list') {
                const { priceList } = await api.query(
                    priceListDetailDocument,
                    { id: source.id },
                    listHeaders,
                );
                if (!priceList) {
                    return [];
                }
                const code = sharedDefaultCode(priceList.currencyCode);
                return listSourceColumns(priceList, await candidates(priceList.currencyCode, [code]));
            }
            if (!market) {
                return [];
            }
            const codes = [sharedDefaultCode(market.currencyCode), ...marketPriceListCodes(market)];
            return missingSourceColumns(market, await candidates(market.currencyCode, codes));
        },
    });
    const ids =
        columnIds ??
        (fromEntries
            ? allEntries.data && [
                  ...new Set(
                      allEntries.data.items.flatMap(variant =>
                          variant.entries.map(entry => entry.priceListId),
                      ),
                  ),
              ]
            : defaults.data);

    // 3. The lists of the columns, and the shared defaults of their currencies.
    const lists = useQuery({
        queryKey: ['priceEditorLists', ids, ...identity],
        enabled: ready && !!ids?.length,
        retry: false,
        queryFn: async () => {
            const read = async (filter: ListFilter, count: number) =>
                (await api.query(priceListListDocument, { options: { filter, take: count } }, listHeaders))
                    .priceLists.items;
            const found = await read({ id: { in: ids } }, ids!.length);
            const codes = [...new Set(found.map(list => sharedDefaultCode(list.currencyCode)))];
            const shared = codes.length ? await read({ code: { in: codes } }, codes.length * 2) : [];
            const sharedDefaults = shared.filter(isSharedDefault);
            const byId = new Map([...found, ...sharedDefaults].map(list => [list.id, list]));
            // Selected variants open with their lists and every shared default, in the variant page's order.
            const order = fromEntries ? entrySourceColumns([...byId.values()]) : ids!;
            return { columns: order.flatMap(id => byId.get(id) ?? []), sharedDefaults };
        },
    });
    const readIds = lists.data && [
        ...new Set([...lists.data.columns, ...lists.data.sharedDefaults].map(list => list.id)),
    ];

    // 4. The Stores and Markets of the column headers.
    const stores = useQuery({
        queryKey: ['priceEditorStores', ...identity],
        enabled: ready,
        retry: false,
        ...noPreviousData,
        queryFn: async () => (await api.query(priceEditorStoresDocument, {}, headers)).stores,
    });

    // 5. The variants of a filter or a search, in the order of the source. A filter of stored
    // prices compares the columns, so it waits for them. Its key starts like the rows', so a save
    // reads it again.
    const storedColumns = useMemo(
        (): StoredColumns | undefined =>
            stored && lists.data && stores.data
                ? {
                      readIds: [
                          ...new Set(
                              [...lists.data.columns, ...lists.data.sharedDefaults].map(list => list.id),
                          ),
                      ],
                      columns: lists.data.columns.map(list => ({
                          list,
                          reach: columnReach(list, stores.data, global),
                      })),
                      sharedDefaults: lists.data.sharedDefaults,
                  }
                : undefined,
        [stored, lists.data, stores.data, global],
    );
    const selection = useQuery({
        queryKey: [
            'priceEditorVariants',
            key,
            'selection',
            view.filter,
            term,
            drafted ? view.draftedIds : undefined,
            stored ? readIds : undefined,
            ...identity,
        ],
        // A filter of stored prices without columns has nothing to compare: the editor says so.
        enabled: ready && selecting && !draftedIds && (!stored || !!storedColumns),
        retry: false,
        placeholderData: sameSource,
        queryFn: (): Promise<Selection> =>
            readSelection({
                source: source!,
                term,
                draftedIds: drafted ? (view.draftedIds ?? []) : undefined,
                stored: stored && storedColumns ? { filter: stored, ...storedColumns } : undefined,
                headers,
                listHeaders,
            }),
    });
    const selected = draftedIds ?? (selection.data?.kind === 'ids' ? selection.data.ids : undefined);
    // A source too large to filter whole shows its page, filtered on screen.
    const filtersPage = selecting && !draftedIds && selection.data?.kind === 'page';
    const byIds = selecting && !filtersPage;
    const narrowed = byIds || searchedProducts;
    // Until a selection is read, the rows of the view before it stay on screen.
    const variantIds = byIds ? selected?.slice(skip, skip + take) : sourceIds;
    const rowsFilter: VariantFilter | undefined = byIds
        ? variantIds?.length
            ? { id: { in: variantIds } }
            : undefined
        : searchedProducts
          ? { _and: [productsFilter!, searchFilter(term!)] }
          : sourceFilter;
    const rowsOrder = byIds ? variantIds : sourceOrder;
    const noRows = variantIds?.length === 0;

    // 6. The variants with their entries in the columns and in the shared defaults.
    const columnEntries = useQuery({
        queryKey: [
            'priceEditorVariants',
            key,
            page,
            readIds,
            byIds ? variantIds : searchedProducts ? term : undefined,
            ...identity,
        ],
        enabled: ready && (!fromEntries || narrowed) && !!rowsFilter && !!readIds?.length,
        retry: false,
        placeholderData: sameSource,
        queryFn: () => readVariants(rowsFilter, rowsOrder, readIds),
    });

    // The first column change of selected variants has no column entries yet. Their entries in
    // every list, read for the default columns of the same page, hold those of any column.
    const entriesOfEveryList =
        !columnEntries.data && allEntries.data?.key === key && (narrowing || allEntries.data?.page === page);
    const rows = (fromEntries && !narrowed) || entriesOfEveryList ? allEntries : columnEntries;
    // While new columns load, the previous rows stay on screen. They hold the entries of the lists
    // they were read for, so the columns of other lists show as loading until their entries arrive.
    const loadedListIds = useMemo(
        () => rows.data?.priceListIds && new Set(rows.data.priceListIds),
        [rows.data],
    );
    const steps = [sourcePage, defaults, allEntries, lists, columnEntries, stores, selection];
    // A source that was deleted, such as the list of a saved selection, shows as gone, not failed.
    const gone = steps.some(step => getApiErrorCode(step.error) === 'ENTITY_NOT_FOUND');
    const failed = gone ? undefined : steps.find(step => step.isError);
    const noColumns = ids?.length === 0 || lists.data?.columns.length === 0;
    // Selected variants need their rows to know that they have no columns. Other sources know it first.
    const settled =
        noRows ||
        (fromEntries && !narrowed
            ? rows.isSuccess && (noColumns || lists.isSuccess)
            : noColumns || (rows.isSuccess && lists.isSuccess));
    const variants = useMemo(() => {
        const loaded = noRows ? [] : (rows.data?.items ?? []);
        return filtersPage && stored && storedColumns
            ? loaded.filter(variant =>
                  storedMatch(stored, variant, storedColumns.columns, storedColumns.sharedDefaults),
              )
            : loaded;
    }, [noRows, rows.data, filtersPage, stored, storedColumns]);
    return {
        canRead,
        global,
        scope,
        listKey: ['priceEditorLists', ...identity],
        listHeaders,
        readHeaders: headers,
        market,
        variants,
        loadedListIds,
        // A list's variants can only be paged by its entries, so its total counts prices, not variants.
        pagesByEntry: source?.kind === 'list' && !byIds,
        totalItems: byIds
            ? selected?.length
            : searchedProducts
              ? rows.data?.totalItems
              : paged
                ? sourcePage.data?.totalItems
                : source?.kind === 'variants'
                  ? source.ids.length
                  : rows.data?.totalItems,
        /** The source can be searched by name or SKU. */
        searchable: canSearch(source),
        /** A filter or a search narrows the rows of the source. */
        narrowed: narrowing,
        /** The source has more variants than a filter reads, so the filter covers the page on screen. */
        filtersPage,
        /** The source no longer exists, such as a deleted price list or Market. */
        gone,
        columns: lists.data?.columns ?? [],
        sharedDefaults: lists.data?.sharedDefaults ?? [],
        stores: stores.data,
        /** The Stores failed to load. `retry` loads them again. */
        storesFailed: stores.isError,
        noColumns,
        permissionsLoaded: permissionsLoaded && !scopeLoading,
        isPending: !!source && canRead && !failed && !gone && !settled,
        isFetching: steps.some(step => step.isFetching),
        forbidden: steps.some(step => isForbiddenError(step.error)),
        error: failed?.error,
        retry: () => steps.filter(step => step.isError).forEach(step => void step.refetch()),
    };
}

export type PriceEditorData = ReturnType<typeof usePriceEditorData>;
export type PriceEditorVariant = PriceEditorData['variants'][number];
export type { VariantPriceList };
