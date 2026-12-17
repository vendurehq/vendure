import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import type { VariablesOf } from '@/vdb/graphql/graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import { getScopeHeaders, getScopeKey } from '@/vdb/utils/scope.js';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

import { missingPricesDocument } from '../../_markets/markets.graphql.js';
import { marketPriceListCodes } from '../../_product-variants/components/market-price/dedicated-list.js';
import { isSharedDefault } from '../../_product-variants/utils/variant-prices.js';
import {
    priceEditorListVariantsDocument,
    priceEditorStoresDocument,
    priceEditorVariantsDocument,
} from '../components/price-editor/price-editor.graphql.js';
import { priceListDetailDocument, priceListListDocument } from '../price-lists.graphql.js';
import { entrySourceColumns, listSourceColumns, missingSourceColumns } from '../utils/price-editor-cells.js';
import {
    canOpenPriceEditor,
    PRICE_EDITOR_PAGE_SIZE,
    sourceParam,
    type PriceEditorSource,
} from '../utils/price-editor-search.js';
import { sharedDefaultCode } from '../utils/price-list-input.js';

import { noPreviousData, type VariantPriceList } from './use-variant-price-lists.js';

/** The entries read per variant. A variant with more shows an error instead of a partial row. */
export const ENTRIES_PER_VARIANT = 200;

type VariantFilter = NonNullable<
    NonNullable<VariablesOf<typeof priceEditorVariantsDocument>['options']>['filter']
>;
type ListFilter = NonNullable<NonNullable<VariablesOf<typeof priceListListDocument>['options']>['filter']>;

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
) {
    const { user, scopes } = useAuth();
    const { scope, isLoading: scopeLoading } = useScope();
    const { hasPermissions, hasGlobalPermissions, permissionsLoaded } = usePermissions();
    // Global access to some unrelated setting does not grant global product access.
    const global = hasGlobalPermissions(['ReadProduct', 'ReadCatalog']);
    const readScope = global ? { kind: 'GLOBAL' as const } : scope;
    const headers =
        readScope?.kind === 'GLOBAL' ? WITHOUT_SCOPE_HEADERS : getScopeHeaders(readScope, uiConfig.api);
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
    const variantIds =
        source?.kind === 'variants'
            ? source.ids.slice(skip, skip + take)
            : paged
              ? sourcePage.data?.variantIds
              : undefined;
    const rowsFilter: VariantFilter | undefined =
        source?.kind === 'products'
            ? { productId: { in: source.ids } }
            : variantIds?.length
              ? { id: { in: variantIds } }
              : undefined;
    const noRows = variantIds?.length === 0;

    /** The variants of the page with their entries in `priceListIds`, or in every list. */
    async function readVariants(priceListIds: string[] | undefined) {
        const { productVariants } = await api.query(
            priceEditorVariantsDocument,
            {
                options: {
                    filter: rowsFilter,
                    // Selected products are paged here. Every other source is already one page of ids.
                    ...(source?.kind === 'products' ? { skip, sort: { productId: 'ASC', id: 'ASC' } } : {}),
                    take,
                },
                entries: {
                    take: ENTRIES_PER_VARIANT,
                    filter: priceListIds && { priceListId: { in: priceListIds } },
                },
            },
            headers,
        );
        const order = new Map(variantIds?.map((id, index) => [id, index]));
        const items = productVariants.items
            .map(({ priceListEntries, ...variant }) => ({
                ...variant,
                entries: priceListEntries.items,
                overflow: priceListEntries.totalItems > priceListEntries.items.length,
            }))
            .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
        return { items, totalItems: productVariants.totalItems, priceListIds, key, page };
    }

    // 2. The default columns. Those of a price list or a Market follow from the source. Those of
    // selected variants or products are the lists that hold their prices, so their rows come first.
    const fromEntries = !columnIds && (source?.kind === 'variants' || source?.kind === 'products');
    const allEntries = useQuery({
        queryKey: ['priceEditorVariants', key, page, 'every list', ...identity],
        enabled: ready && fromEntries && !!rowsFilter,
        retry: false,
        placeholderData: sameSource,
        queryFn: () => readVariants(undefined),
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

    // 4. The variants with their entries in the columns and in the shared defaults.
    const columnEntries = useQuery({
        queryKey: ['priceEditorVariants', key, page, readIds, ...identity],
        enabled: ready && !fromEntries && !!rowsFilter && !!readIds?.length,
        retry: false,
        placeholderData: sameSource,
        queryFn: () => readVariants(readIds),
    });

    // 5. The Stores and Markets of the column headers.
    const stores = useQuery({
        queryKey: ['priceEditorStores', ...identity],
        enabled: ready,
        retry: false,
        ...noPreviousData,
        queryFn: async () => (await api.query(priceEditorStoresDocument, {}, headers)).stores,
    });

    // The first column change of selected variants has no column entries yet. Their entries in
    // every list, read for the default columns of the same page, hold those of any column.
    const entriesOfEveryList =
        !columnEntries.data && allEntries.data?.key === key && allEntries.data?.page === page;
    const rows = fromEntries || entriesOfEveryList ? allEntries : columnEntries;
    // While new columns load, the previous rows stay on screen. They hold the entries of the lists
    // they were read for, so the columns of other lists show as loading until their entries arrive.
    const loadedListIds = useMemo(
        () => rows.data?.priceListIds && new Set(rows.data.priceListIds),
        [rows.data],
    );
    const steps = [sourcePage, defaults, allEntries, lists, columnEntries, stores];
    const failed = steps.find(step => step.isError);
    const noColumns = ids?.length === 0 || lists.data?.columns.length === 0;
    // Selected variants need their rows to know that they have no columns. Other sources know it first.
    const settled =
        noRows ||
        (fromEntries
            ? rows.isSuccess && (noColumns || lists.isSuccess)
            : noColumns || (rows.isSuccess && lists.isSuccess));
    return {
        canRead,
        global,
        scope,
        listKey: ['priceEditorLists', ...identity],
        listHeaders,
        readHeaders: headers,
        market,
        variants: noRows ? [] : (rows.data?.items ?? []),
        loadedListIds,
        // A list's variants can only be paged by its entries, so its total counts prices, not variants.
        pagesByEntry: source?.kind === 'list',
        totalItems: paged
            ? sourcePage.data?.totalItems
            : source?.kind === 'variants'
              ? source.ids.length
              : rows.data?.totalItems,
        columns: lists.data?.columns ?? [],
        sharedDefaults: lists.data?.sharedDefaults ?? [],
        stores: stores.data,
        /** The Stores failed to load. `retry` loads them again. */
        storesFailed: stores.isError,
        noColumns,
        permissionsLoaded: permissionsLoaded && !scopeLoading,
        isPending: !!source && canRead && !failed && !settled,
        isFetching: steps.some(step => step.isFetching),
        forbidden: steps.some(step => isForbiddenError(step.error)),
        error: failed?.error,
        retry: () => steps.filter(step => step.isError).forEach(step => void step.refetch()),
    };
}

export type PriceEditorData = ReturnType<typeof usePriceEditorData>;
export type PriceEditorVariant = PriceEditorData['variants'][number];
export type { VariantPriceList };
