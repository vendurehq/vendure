import { CustomerSelector } from '@/vdb/components/shared/customer-selector.js';
import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import {
    PaginatedListDataTable,
    PaginatedListDataTableKey,
} from '@/vdb/components/shared/paginated-list-data-table.js';
import { addCustomFields } from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { getUserFacingErrorMessage } from '@/vdb/utils/api-error.js';
import { getCustomerName } from '@/vdb/utils/customer-name.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQueryClient } from '@tanstack/react-query';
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
        onError: error => {
            toast.error(t`Failed to add customer to group`, {
                description: getUserFacingErrorMessage(error),
            });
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
                        meta: { dependencies: ['firstName', 'lastName', 'emailAddress'] },
                        header: () => <Trans>Name</Trans>,
                        cell: ({ row }) => {
                            return (
                                <DetailPageButton
                                    href={`/customers/${row.original.id}`}
                                    search={storeSearch}
                                    label={getCustomerName(row.original)}
                                />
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
