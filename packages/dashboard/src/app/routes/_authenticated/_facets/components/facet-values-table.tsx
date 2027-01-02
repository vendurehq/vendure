import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { PaginatedListDataTable } from '@/vdb/components/shared/paginated-list-data-table.js';
import { Button } from '@/vdb/components/ui/button.js';
import { addCustomFields } from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { SortingState } from '@tanstack/react-table';
import { PlusIcon } from 'lucide-react';
import { ReactNode, useRef, useState } from 'react';

import { useLocalStoreSearch } from '../../../../common/store-search-scope.js';

import { DeleteFacetValuesBulkAction } from './facet-value-bulk-actions.js';

const pageId = 'facet-values-table';

export const facetValueListDocument = graphql(`
    query FacetValueList($options: FacetValueListOptions) {
        facetValues(options: $options) {
            items {
                id
                createdAt
                updatedAt
                name
                code
                customFields
            }
            totalItems
        }
    }
`);

export interface FacetValuesTableProps {
    facetId: string;
    registerRefresher?: (refresher: () => void) => void;
    title?: ReactNode;
    readOnly?: boolean;
}

export function FacetValuesTable(props: Readonly<FacetValuesTableProps>) {
    // The page can stay mounted when the facet changes. The key gives each facet its own component
    // state: the selection, the page, the sorting and the rows shown while a query loads.
    return <ValuesOfFacetTable key={props.facetId} {...props} />;
}

function ValuesOfFacetTable({
    facetId,
    registerRefresher,
    title,
    readOnly,
}: Readonly<FacetValuesTableProps>) {
    const { t } = useLingui();
    const storeSearch = useLocalStoreSearch();
    const [sorting, setSorting] = useState<SortingState>([]);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const { setTableSettings, settings } = useUserSettings();
    const refreshRef = useRef<() => void>(() => {});

    const tableSettings = pageId ? settings.tableSettings?.[pageId] : undefined;
    const defaultVisibility = {
        name: true,
        code: true,
    };

    const columnVisibility = pageId
        ? (tableSettings?.columnVisibility ?? defaultVisibility)
        : defaultVisibility;
    const columnOrder = pageId ? (tableSettings?.columnOrder ?? []) : ['name', 'code'];
    const columnFilters = pageId ? tableSettings?.columnFilters : [];

    return (
        <PaginatedListDataTable
            title={title}
            rowLinks
            // Draws as many loading rows as this facet had values at the last load
            rowCountKey={`facet-values:${facetId}`}
            actions={
                readOnly ? undefined : (
                    <Button
                        render={<Link to={`/facets/${facetId}/values/new`} search={storeSearch ?? {}} />}
                        variant="outline"
                    >
                        <PlusIcon />
                        <Trans>Add facet value</Trans>
                    </Button>
                )
            }
            listQuery={addCustomFields(facetValueListDocument)}
            // The facet is in the filter only, which the default query key leaves out
            transformQueryKey={queryKey => [...queryKey, facetId]}
            page={page}
            itemsPerPage={pageSize}
            sorting={sorting}
            columnFilters={columnFilters}
            defaultColumnOrder={columnOrder}
            defaultVisibility={columnVisibility}
            onPageChange={(table, page, perPage) => {
                if (pageId) {
                    setPageSize(perPage);
                    setPage(page);
                }
            }}
            onSortChange={(table, sorting) => {
                setSorting(sorting);
            }}
            onFilterChange={(table, filters) => {
                if (pageId) {
                    setTableSettings(pageId, 'columnFilters', filters);
                }
            }}
            onColumnVisibilityChange={(table, columnVisibility) => {
                if (pageId) {
                    setTableSettings(pageId, 'columnVisibility', columnVisibility);
                }
            }}
            registerRefresher={refresher => {
                refreshRef.current = refresher;
                registerRefresher?.(refresher);
            }}
            transformVariables={variables => {
                const filter = variables.options?.filter ?? {};
                return {
                    options: {
                        filter: {
                            ...filter,
                            facetId: { eq: facetId },
                        },
                        sort: variables.options?.sort,
                        take: pageSize,
                        skip: (page - 1) * pageSize,
                    },
                };
            }}
            searchPlaceholder={t`Search facet values...`}
            onSearchTermChange={searchTerm => {
                return {
                    name: {
                        contains: searchTerm,
                    },
                };
            }}
            customizeColumns={{
                name: {
                    header: 'Name',
                    cell: ({ row }) => (
                        <DetailPageButton
                            id={row.original.id}
                            label={row.original.name}
                            href={`/facets/${facetId}/values/${row.original.id}`}
                            search={storeSearch}
                        />
                    ),
                },
            }}
            bulkActions={
                readOnly
                    ? false
                    : [
                          {
                              component: DeleteFacetValuesBulkAction,
                          },
                      ]
            }
        />
    );
}
