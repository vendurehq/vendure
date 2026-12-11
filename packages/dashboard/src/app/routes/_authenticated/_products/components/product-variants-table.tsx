import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import {
    PaginatedListDataTable,
    PaginatedListRefresherRegisterFn,
} from '@/vdb/components/shared/paginated-list-data-table.js';
import { usePage } from '@/vdb/hooks/use-page.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { useLingui } from '@lingui/react/macro';
import { ColumnFiltersState, SortingState } from '@tanstack/react-table';
import { ReactNode, useState } from 'react';
import {
    AssignFacetValuesToProductVariantsBulkAction,
    DeleteProductVariantsBulkAction,
    ListProductVariantsInStoreBulkAction,
    PauseProductVariantsInStoreBulkAction,
    ResumeProductVariantsInStoreBulkAction,
    UnlistProductVariantsFromStoreBulkAction,
} from '../../_product-variants/components/product-variant-bulk-actions.js';
import { VariantPriceSummaryCell } from '../../_product-variants/components/variant-prices/variant-price-summary-cell.js';
import { productVariantListDocument } from '../products.graphql.js';

interface ProductVariantsTableProps {
    productId: string;
    registerRefresher?: PaginatedListRefresherRegisterFn;
    title?: ReactNode;
    actions?: ReactNode;
}

const disabledColumn = { meta: { disabled: true } };
const BasePricesCell = ({ row }: { row: { original: { id: string } } }) => (
    <VariantPriceSummaryCell productVariantId={row.original.id} />
);

export function ProductVariantsTable({
    productId,
    registerRefresher,
    title,
    actions,
}: ProductVariantsTableProps) {
    const { pageId } = usePage();
    const { setTableSettings } = useUserSettings();
    const { t } = useLingui();
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [sorting, setSorting] = useState<SortingState>([]);
    const [filters, setFilters] = useState<ColumnFiltersState>([]);

    return (
        <PaginatedListDataTable
            title={title}
            actions={actions}
            registerRefresher={registerRefresher}
            listQuery={productVariantListDocument}
            transformVariables={variables => ({
                ...variables,
                productId,
            })}
            defaultVisibility={{
                featuredAsset: true,
                name: true,
                enabled: true,
                basePrices: true,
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
                    cell: ({ row: { original } }) => (
                        <DetailPageButton
                            href={`../../product-variants/${original.id}`}
                            label={original.name}
                        />
                    ),
                },
                // Prices and stock differ per Store and Market: the base prices of every Market
                // show here, the rest on the variant page.
                currencyCode: disabledColumn,
                price: disabledColumn,
                priceWithTax: disabledColumn,
                stockLevels: disabledColumn,
            }}
            additionalColumns={{
                basePrices: {
                    header: t`Base prices`,
                    enableSorting: false,
                    cell: BasePricesCell,
                    meta: { width: '24rem' },
                },
            }}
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
