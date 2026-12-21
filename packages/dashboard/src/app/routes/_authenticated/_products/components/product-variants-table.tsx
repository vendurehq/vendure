import { Money } from '@/vdb/components/data-display/money.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import {
    PaginatedListDataTable,
    PaginatedListRefresherRegisterFn,
} from '@/vdb/components/shared/paginated-list-data-table.js';
import { PickAStorePrompt } from '@/vdb/components/shared/pick-a-store-prompt.js';
import { StockLevelLabel } from '@/vdb/components/shared/stock-level-label.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { usePage } from '@/vdb/hooks/use-page.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { type DashboardScope, isWithoutListStore } from '@/vdb/utils/scope.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { ColumnFiltersState, SortingState } from '@tanstack/react-table';
import { ReactNode, useState } from 'react';

import { ScopeStorePicker } from '../../../../common/scope-store-picker.js';
import { useLocalStoreSearch } from '../../../../common/store-search-scope.js';
import {
    AssignFacetValuesToProductVariantsBulkAction,
    DeleteProductVariantsBulkAction,
    EditProductVariantPricesBulkAction,
    ListProductVariantsInStoreBulkAction,
    PauseProductVariantsInStoreBulkAction,
    ResumeProductVariantsInStoreBulkAction,
    UnlistProductVariantsFromStoreBulkAction,
} from '../../_product-variants/components/product-variant-bulk-actions.js';
import { productVariantListDocument } from '../products.graphql.js';

interface ProductVariantsTableProps {
    productId: string;
    registerRefresher?: PaginatedListRefresherRegisterFn;
    title?: ReactNode;
    actions?: ReactNode;
}

// Hoisted to module scope so re-renders (e.g. "Load more" in the dropdown) do not unmount the cell
const PickAStoreForPriceCell = () => <PickAStorePrompt />;
const PickAStoreForStockCell = () => <PickAStorePrompt message={<Trans>Pick a Store to see stock</Trans>} />;
const disabledColumn = { meta: { disabled: true } };
// Wide enough for the whole prompt; at the default text column width it is cut on both sides
const promptColumnMeta = { width: '10rem' };

export function ProductVariantsTable(props: Readonly<ProductVariantsTableProps>) {
    // The Store whose variants, prices and stock the table shows: the page's scope until the
    // table's "Sold in" picker or a "Pick a Store" prompt picks one. The page can stay mounted when
    // the product changes, and a Store picked for one product is not the next product's.
    const [picked, setPicked] = useState<{ productId: string; scope: DashboardScope }>();
    const scope = picked?.productId === props.productId ? picked.scope : undefined;
    // The key gives each product its own component state: the selection, the page, the sorting, the
    // filters and the rows shown while a query loads.
    return (
        <LocalScopeProvider
            scope={scope}
            onScopeChange={next => setPicked({ productId: props.productId, scope: next })}
        >
            <VariantsOfProductTable key={props.productId} {...props} />
        </LocalScopeProvider>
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
    // Prices and stock exist per Store (global or Seller without a Store has none)
    const hasNoStore = isWithoutListStore({ scope, store });
    // A variant of the table's Store opens in that Store, which can read it
    const storeSearch = useLocalStoreSearch();
    const localScopeKey = useLocalScope()?.queryKey;
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [sorting, setSorting] = useState<SortingState>([]);
    const [filters, setFilters] = useState<ColumnFiltersState>([]);

    return (
        <PaginatedListDataTable
            title={title}
            rowLinks
            // Draws as many loading rows as this product had variants in this Store at the last load
            rowCountKey={['product-variants', productId, localScopeKey].filter(Boolean).join(':')}
            actions={
                <>
                    <ScopeStorePicker label={<Trans>Sold in</Trans>} />
                    {actions}
                </>
            }
            registerRefresher={registerRefresher}
            listQuery={productVariantListDocument}
            transformVariables={variables => ({
                ...variables,
                productId,
            })}
            // The default query key does not include productId, so without it all products share one cache entry
            transformQueryKey={queryKey => [...queryKey, productId]}
            defaultVisibility={{
                featuredAsset: true,
                name: true,
                enabled: true,
                ...(hasNoStore
                    ? { pricePrompt: true, stockPrompt: true }
                    : { price: true, priceWithTax: true, stockLevels: true }),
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
                          // Null without a Market: there is no currency to name, as there is no price
                          cell: ({ row: { original } }) =>
                              original.currencyCode ? (
                                  formatCurrencyName(original.currencyCode, 'full')
                              ) : (
                                  <span className="text-muted-foreground">—</span>
                              ),
                      },
                price: hasNoStore
                    ? disabledColumn
                    : {
                          meta: {
                              dependencies: ['currencyCode'],
                          },
                          cell: ({ row: { original } }) => (
                              <Money value={original.price} currency={original.currencyCode ?? undefined} />
                          ),
                      },
                priceWithTax: hasNoStore
                    ? disabledColumn
                    : {
                          meta: {
                              dependencies: ['currencyCode'],
                          },
                          cell: ({ row: { original } }) => (
                              <Money
                                  value={original.priceWithTax}
                                  currency={original.currencyCode ?? undefined}
                              />
                          ),
                      },
                stockLevels: hasNoStore
                    ? disabledColumn
                    : {
                          cell: ({ row: { original } }) => (
                              <StockLevelLabel stockLevels={original.stockLevels} />
                          ),
                      },
            }}
            additionalColumns={
                hasNoStore
                    ? {
                          pricePrompt: {
                              header: t`Price`,
                              enableSorting: false,
                              cell: PickAStoreForPriceCell,
                              meta: promptColumnMeta,
                          },
                          stockPrompt: {
                              header: t`Stock levels`,
                              enableSorting: false,
                              cell: PickAStoreForStockCell,
                              meta: promptColumnMeta,
                          },
                      }
                    : undefined
            }
            page={page}
            itemsPerPage={pageSize}
            sorting={sorting}
            columnFilters={filters}
            onPageChange={(_, page, perPage) => {
                setPage(page);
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
