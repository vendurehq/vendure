import { Money } from '@/vdb/components/data-display/money.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import {
    PaginatedListDataTable,
    PaginatedListRefresherRegisterFn,
} from '@/vdb/components/shared/paginated-list-data-table.js';
import { StockLevelLabel } from '@/vdb/components/shared/stock-level-label.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { usePage } from '@/vdb/hooks/use-page.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { type DashboardScope, isWithoutListStore } from '@/vdb/utils/scope.js';
import { useLingui } from '@lingui/react/macro';
import { ColumnFiltersState, SortingState } from '@tanstack/react-table';
import { ReactNode, useCallback, useState } from 'react';

import { useBasePricesColumn } from '../../../../common/prices/use-base-prices-column.js';
import { StoreFilterScope } from '../../../../common/store-filter/store-filter-scope.js';
import { useStoreFilter } from '../../../../common/store-filter/use-store-filter.js';
import { useStoresColumn } from '../../../../common/store-filter/use-stores-column.js';
import { useLocalStoreSearch } from '../../../../common/store-search-scope.js';
import {
    AssignFacetValuesToProductVariantsBulkAction,
    DeleteProductVariantsBulkAction,
    EditProductVariantPricesBulkAction,
    ListProductVariantsInStoreBulkAction,
    PauseProductVariantsInStoreBulkAction,
    ResumeProductVariantsInStoreBulkAction,
    UnlistProductVariantsFromStoreBulkAction,
} from '../../../../common/variants/product-variant-bulk-actions.js';
import { productVariantListDocument } from '../products.graphql.js';

interface ProductVariantsTableProps {
    productId: string;
    registerRefresher?: PaginatedListRefresherRegisterFn;
    title?: ReactNode;
    actions?: ReactNode;
}

const disabledColumn = { meta: { disabled: true } };

export function ProductVariantsTable(props: Readonly<ProductVariantsTableProps>) {
    const { productId } = props;
    // The Store of the table's Store filter, whose variants, prices and stock it shows. The page can
    // stay mounted when the product changes, and the filter of one product is not the next one's.
    const [filter, setFilter] = useState<{ productId: string; scope: DashboardScope | undefined }>();
    const setFilterScope = useCallback(
        (scope: DashboardScope | undefined) => setFilter({ productId, scope }),
        [productId],
    );
    // The key gives each product its own component state: the selection, the page, the sorting, the
    // filters and the rows shown while a query loads.
    return (
        <StoreFilterScope
            scope={filter?.productId === productId ? filter.scope : undefined}
            onScopeChange={setFilterScope}
        >
            <VariantsOfProductTable key={productId} {...props} />
        </StoreFilterScope>
    );
}

function VariantsOfProductTable({
    productId,
    registerRefresher,
    title,
    actions,
}: Readonly<ProductVariantsTableProps>) {
    const { pageId } = usePage();
    const { setTableSettings } = useUserSettings();
    const { formatCurrencyName } = useLocalFormat();
    const { t } = useLingui();
    const { scope, store } = useScope();
    // The price which a buyer pays exists per Store (global or Seller without a Store has none)
    const hasNoStore = isWithoutListStore({ scope, store });
    const basePrices = useBasePricesColumn({ isShown: hasNoStore });
    const stores = useStoresColumn();
    const storeFilter = useStoreFilter();
    // A variant of the table's Store opens in that Store, which can read it
    const storeSearch = useLocalStoreSearch();
    const localScopeKey = useLocalScope()?.queryKey;
    // Another Store has other variants, so its list starts at the first page
    const [{ page, pageScopeKey }, setPage] = useState({ page: 1, pageScopeKey: localScopeKey });
    const [pageSize, setPageSize] = useState(10);
    const [sorting, setSorting] = useState<SortingState>([]);
    const [filters, setFilters] = useState<ColumnFiltersState>([]);

    return (
        <PaginatedListDataTable
            title={title}
            rowLinks
            // Draws as many loading rows as this product had variants in this Store at the last load
            rowCountKey={['product-variants', productId, localScopeKey].filter(Boolean).join(':')}
            actions={actions}
            registerRefresher={registerRefresher}
            listQuery={productVariantListDocument}
            transformVariables={variables => ({
                ...storeFilter.transformVariables(variables),
                productId,
            })}
            // The default query key does not include productId, so without it all products share one cache entry
            transformQueryKey={queryKey => [...queryKey, productId]}
            defaultVisibility={{
                featuredAsset: true,
                name: true,
                enabled: true,
                stockLevels: true,
                ...(hasNoStore ? {} : { price: true, priceWithTax: true }),
                ...basePrices.defaultVisibility,
                ...stores.defaultVisibility,
            }}
            bulkActions={[
                [
                    {
                        component: ListProductVariantsInStoreBulkAction,
                        order: 100,
                    },
                    {
                        component: PauseProductVariantsInStoreBulkAction,
                        order: 110,
                    },
                    {
                        component: ResumeProductVariantsInStoreBulkAction,
                        order: 120,
                    },
                    {
                        component: UnlistProductVariantsFromStoreBulkAction,
                        order: 130,
                    },
                    {
                        component: EditProductVariantPricesBulkAction,
                        order: 200,
                    },
                    {
                        component: AssignFacetValuesToProductVariantsBulkAction,
                        order: 300,
                    },
                ],
                [
                    {
                        component: DeleteProductVariantsBulkAction,
                    },
                ],
            ]}
            customizeColumns={{
                ...basePrices.customizeColumns,
                ...stores.customizeColumns,
                name: {
                    header: t`Variant name`,
                    // Truncation can hide the size or other distinguishing option at the end of the name.
                    cell: ({ row: { original } }) => (
                        <DetailPageButton
                            href={`../../product-variants/${original.id}`}
                            label={original.name}
                            search={storeSearch}
                            className="inline-block text-balance wrap-anywhere whitespace-normal"
                        />
                    ),
                },
                currencyCode: hasNoStore
                    ? disabledColumn
                    : {
                          // A variant has no currency in a context without a Market, so nothing is shown
                          cell: ({ row: { original } }) =>
                              original.currencyCode
                                  ? formatCurrencyName(original.currencyCode, 'full')
                                  : null,
                      },
                price: hasNoStore
                    ? disabledColumn
                    : {
                          meta: {
                              dependencies: ['currencyCode'],
                          },
                          cell: ({ row: { original } }) =>
                              original.currencyCode ? (
                                  <Money value={original.price} currency={original.currencyCode} />
                              ) : null,
                      },
                priceWithTax: hasNoStore
                    ? disabledColumn
                    : {
                          meta: {
                              dependencies: ['currencyCode'],
                          },
                          cell: ({ row: { original } }) =>
                              original.currencyCode ? (
                                  <Money value={original.priceWithTax} currency={original.currencyCode} />
                              ) : null,
                      },
                stockLevels: {
                    cell: ({ row: { original } }) => <StockLevelLabel stockLevels={original.stockLevels} />,
                },
            }}
            additionalColumns={storeFilter.additionalColumns}
            facetedFilters={storeFilter.facetedFilters}
            page={pageScopeKey === localScopeKey ? page : 1}
            itemsPerPage={pageSize}
            sorting={sorting}
            columnFilters={filters}
            onPageChange={(_, page, perPage) => {
                setPage({ page, pageScopeKey: localScopeKey });
                setPageSize(perPage);
            }}
            onSortChange={(_, sorting) => {
                setSorting(sorting);
            }}
            onFilterChange={(_, filters) => {
                setFilters(filters);
            }}
            onColumnVisibilityChange={(_, columnVisibility) => {
                if (pageId) {
                    setTableSettings(pageId, 'columnVisibility', columnVisibility);
                }
            }}
        />
    );
}
