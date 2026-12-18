import { CustomerSelector } from '@/vdb/components/shared/customer-selector.js';
import {
    PaginatedListDataTable,
    PaginatedListDataTableKey,
} from '@/vdb/components/shared/paginated-list-data-table.js';
import { Button } from '@/vdb/components/ui/button.js';
import { addCustomFields } from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ColumnFiltersState, SortingState } from '@tanstack/react-table';
import { ReactNode, useMemo, useState } from 'react';
import { toast } from 'sonner';

import { useLocalStoreSearch } from '../../../../common/store-search-scope.js';
import { addCustomerToGroupDocument } from '../../_customers/customers.graphql.js';

import { createRemoveFromGroupBulkAction } from './customer-group-members-bulk-actions.js';

export const customerGroupMemberListDocument = graphql(`
    query CustomerGroupMemberList($id: ID!, $options: CustomerListOptions) {
        customerGroup(id: $id) {
            customers(options: $options) {
                items {
                    id
                    createdAt
                    updatedAt
                    firstName
                    lastName
                    emailAddress
                }
                totalItems
            }
        }
    }
`);

export interface CustomerGroupMembersTableProps {
    customerGroupId: string;
    canAddCustomers?: boolean;
    title?: ReactNode;
}

export function CustomerGroupMembersTable({
    customerGroupId,
    canAddCustomers = true,
    title,
}: CustomerGroupMembersTableProps) {
    const [sorting, setSorting] = useState<SortingState>([]);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [filters, setFilters] = useState<ColumnFiltersState>([]);
    const { t } = useLingui();
    const queryClient = useQueryClient();
    const scopedApi = useScopedApi();
    // A customer of a group opened in a Store opens in that Store, whose pool it is in
    const storeSearch = useLocalStoreSearch();

    const bulkActions = useMemo(
        () => [{ component: createRemoveFromGroupBulkAction(customerGroupId) }],
        [customerGroupId],
    );

    const { mutate: addCustomerToGroup } = useMutation({
        mutationFn: scopedApi.mutate(addCustomerToGroupDocument),
        onSuccess: () => {
            toast.success(t`Customer added to group`);
            queryClient.invalidateQueries({
                queryKey: [PaginatedListDataTableKey, customerGroupMemberListDocument],
            });
        },
        onError: () => {
            toast.error(t`Failed to add customer to group`);
        },
    });

    return (
        <div>
            <PaginatedListDataTable
                title={title}
                actions={
                    canAddCustomers ? (
                        <CustomerSelector
                            onSelect={customer => {
                                addCustomerToGroup({
                                    customerId: customer.id,
                                    groupId: customerGroupId,
                                });
                            }}
                            label={<Trans>Add customer</Trans>}
                        />
                    ) : undefined
                }
                listQuery={addCustomFields(customerGroupMemberListDocument)}
                transformVariables={variables => ({
                    ...variables,
                    id: customerGroupId,
                })}
                bulkActions={bulkActions}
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
                searchPlaceholder={t`Search customers...`}
                onSearchTermChange={searchTerm => {
                    return {
                        _or: [
                            { lastName: { contains: searchTerm } },
                            { emailAddress: { contains: searchTerm } },
                        ],
                    };
                }}
                additionalColumns={{
                    name: {
                        header: 'Name',
                        cell: ({ row }) => {
                            const value = `${row.original.firstName} ${row.original.lastName}`;
                            return (
                                <Button
                                    render={
                                        <Link
                                            to="/customers/$id"
                                            params={{ id: row.original.id }}
                                            search={storeSearch ?? {}}
                                        />
                                    }
                                    variant="ghost"
                                >
                                    {value}
                                </Button>
                            );
                        },
                    },
                }}
                defaultColumnOrder={['name', 'emailAddress']}
                defaultVisibility={{
                    id: false,
                    createdAt: false,
                    updatedAt: false,
                    firstName: false,
                    lastName: false,
                }}
            />
        </div>
    );
}
