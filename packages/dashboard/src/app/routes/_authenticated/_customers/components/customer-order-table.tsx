import { Money } from '@/vdb/components/data-display/money.js';
import { PaginatedListDataTable } from '@/vdb/components/shared/paginated-list-data-table.js';
import {
    OrderCodeCell,
    OrderStateCell,
} from '@/vdb/components/shared/table-cell/order-table-cell-components.js';
import { useLingui } from '@lingui/react/macro';
import { ColumnFiltersState, SortingState } from '@tanstack/react-table';
import { DataTableSkeletonLine } from '@vendure-io/ui/components/molecules/data-table/data-table';
import { ReactNode, useState } from 'react';

import { OrderStoreLabel } from '../../_orders/components/order-list-cells.js';
import { customerOrderListDocument } from '../customers.graphql.js';

interface CustomerOrderTableProps {
    customerId: string;
    title?: ReactNode;
}

/** As tall as a loaded date, which has its time on a second line, so a row keeps its height. */
const dateSkeleton = (
    <div className="flex flex-col">
        <DataTableSkeletonLine className="text-sm" />
        <DataTableSkeletonLine className="text-xs" />
    </div>
);

export function CustomerOrderTable({ customerId, title }: Readonly<CustomerOrderTableProps>) {
    const { t } = useLingui();
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [sorting, setSorting] = useState<SortingState>([{ id: 'orderPlacedAt', desc: true }]);
    const [filters, setFilters] = useState<ColumnFiltersState>([]);

    return (
        <PaginatedListDataTable
            title={title}
            rowLinks
            listQuery={customerOrderListDocument}
            // Draws as many skeleton rows as this customer had orders at the last load
            rowCountKey={`customer-orders:${customerId}`}
            skeletonCells={{ orderPlacedAt: dateSkeleton }}
            // The customer is a query variable, which the default key leaves out
            transformQueryKey={key => [...key, customerId]}
            transformVariables={variables => {
                return {
                    ...variables,
                    customerId,
                };
            }}
            defaultVisibility={{
                id: false,
                createdAt: false,
                updatedAt: false,
                type: false,
                currencyCode: false,
                total: false,
                // On a page in one Store, every order is in that Store
                storeId: false,
            }}
            customizeColumns={{
                total: {
                    header: () => <div className="text-end">{t`Total`}</div>,
                    cell: ({ cell, row }) => {
                        const value = cell.getValue();
                        const currencyCode = row.original.currencyCode;
                        return (
                            <div className="text-end">
                                <Money value={value} currency={currencyCode} />
                            </div>
                        );
                    },
                },
                totalWithTax: {
                    header: () => <div className="text-end">{t`Total with Tax`}</div>,
                    cell: ({ cell, row }) => {
                        const value = cell.getValue();
                        const currencyCode = row.original.currencyCode;
                        return (
                            <div className="text-end">
                                <Money value={value} currency={currencyCode} />
                            </div>
                        );
                    },
                },
                state: {
                    header: () => t`State`,
                    cell: OrderStateCell,
                },
                // The link opens the order in its Store, also with the Store column hidden
                code: {
                    header: () => t`Code`,
                    meta: { dependencies: ['storeId'] },
                    cell: OrderCodeCell,
                },
                storeId: {
                    cell: ({ row }) =>
                        row.original.storeId ? <OrderStoreLabel storeId={row.original.storeId} /> : null,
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
        />
    );
}
