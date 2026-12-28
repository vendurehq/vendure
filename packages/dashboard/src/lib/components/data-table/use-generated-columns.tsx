import { IdentifierDisplay } from '@/vdb/components/data-display/identifier.js';
import { useAllBulkActions } from '@/vdb/components/data-table/use-all-bulk-actions.js';
import { toast } from '@/vdb/components/ui/sonner.js';
import { DisplayComponent } from '@/vdb/framework/component-registry/display-component.js';
import {
    FieldInfo,
    getOperationVariablesFields,
    getTypeFieldInfo,
    isEnumType,
} from '@/vdb/framework/document-introspection/get-document-structure.js';
import {
    generateDisplayComponentKey,
    getDisplayComponent,
} from '@/vdb/framework/extension-api/display-component-extensions.js';
import { BulkActionGroup, BulkActionsInput } from '@/vdb/framework/extension-api/types/index.js';
import { api } from '@/vdb/graphql/api.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { usePageBlock } from '@/vdb/hooks/use-page-block.js';
import { usePage } from '@/vdb/hooks/use-page.js';
import { usePaginatedList } from '@/vdb/hooks/use-paginated-list.js';
import { TypedDocumentNode } from '@graphql-typed-document-node/core';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import {
    AccessorFnColumnDef,
    AccessorKeyColumnDef,
    CellContext,
    ColumnDef,
    createColumnHelper,
    flexRender,
    Row,
} from '@tanstack/react-table';
import { EllipsisIcon, TrashIcon } from 'lucide-react';
import { memo, useMemo, type ReactNode } from 'react';

import {
    AdditionalColumns,
    AllItemFieldKeys,
    CustomizeColumnConfig,
    FacetedFilterConfig,
    PaginatedListItemFields,
    RowAction,
} from '../shared/paginated-list-data-table.js';
import { Button } from '../ui/button.js';
import { Checkbox } from '../ui/checkbox.js';
import {
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '../ui/dropdown-menu.js';

import { BulkActionMenu, BulkActionMenuContent } from './bulk-action-menu.js';
import { DataTableBulkActionItem } from './data-table-bulk-action-item.js';
import { DataTableColumnHeader } from './data-table-column-header.js';
import { isDateField } from './date-field.js';
import { getRowLabel } from './row-label.js';

/**
 * @description
 * This hook is used to generate the columns for a data table, combining the fields
 * from the query with the additional columns and the custom fields.
 *
 * It also
 * - adds the row actions and the delete mutation.
 * - adds the row selection column.
 * - adds the custom field columns.
 */

/** A column width of 1 px: the column is as narrow as its content allows. */
const SHRINK_TO_CONTENT = 1;
export function useGeneratedColumns<T extends TypedDocumentNode<any, any>>({
    fields,
    customizeColumns,
    rowActions,
    bulkActions,
    deleteMutation,
    additionalColumns,
    defaultColumnOrder,
    facetedFilters,
    includeSelectionColumn = true,
    includeActionsColumn = true,
    enableSorting = true,
}: Readonly<{
    fields: FieldInfo[];
    customizeColumns?: CustomizeColumnConfig<T>;
    rowActions?: RowAction<PaginatedListItemFields<T>>[];
    bulkActions?: BulkActionsInput;
    deleteMutation?: TypedDocumentNode<any, any>;
    additionalColumns?: AdditionalColumns<T>;
    defaultColumnOrder?: Array<string | number | symbol>;
    facetedFilters?: FacetedFilterConfig<T>;
    includeSelectionColumn?: boolean;
    includeActionsColumn?: boolean;
    enableSorting?: boolean;
}>): {
    columns: Array<AccessorKeyColumnDef<any> | AccessorFnColumnDef<any>>;
    customFieldColumnNames: string[];
} {
    const { pageId } = usePage();
    const pageBlock = usePageBlock();
    const { t } = useLingui();
    const columnHelper = createColumnHelper<PaginatedListItemFields<T>>();
    const allBulkActions = useAllBulkActions(bulkActions ?? []);

    const { columns, customFieldColumnNames } = useMemo(() => {
        const columnConfigs: Array<{ fieldInfo: FieldInfo; isCustomField: boolean }> = [];
        const customFieldColumnNames: string[] = [];

        columnConfigs.push(
            ...fields // Filter out custom fields
                .filter(field => field.name !== 'customFields' && !field.type.endsWith('CustomFields'))
                .map(field => ({ fieldInfo: field, isCustomField: false })),
        );

        const customFieldColumn = fields.find(field => field.name === 'customFields');
        if (customFieldColumn && customFieldColumn.type !== 'JSON') {
            const customFieldFields = getTypeFieldInfo(customFieldColumn.type);
            columnConfigs.push(
                ...customFieldFields.map(field => ({ fieldInfo: field, isCustomField: true })),
            );
            customFieldColumnNames.push(...customFieldFields.map(field => field.name));
        }

        const getDisplayComponentId = (columnId: string) =>
            pageId && pageBlock?.blockId
                ? generateDisplayComponentKey(pageId, pageBlock.blockId, columnId)
                : undefined;

        const queryBasedColumns = columnConfigs.map(({ fieldInfo, isCustomField }) => {
            const customConfig = customizeColumns?.[fieldInfo.name as unknown as AllItemFieldKeys<T>] ?? {};

            const disabled = customConfig.meta?.disabled ?? false;

            if (disabled) {
                return null;
            }

            const { header, meta, cell: customCell, ...customConfigRest } = customConfig;
            const enableColumnFilter =
                (fieldInfo.isScalar || isEnumType(fieldInfo.type)) && !facetedFilters?.[fieldInfo.name];
            const displayComponentId = getDisplayComponentId(fieldInfo.name);

            // A component registered via addDisplayComponent() takes precedence over a
            // core-supplied `cell` function (e.g. the Money cell on price columns). Both
            // paths look the registry up at cell-render time, so a registration made after
            // the column was generated applies on the table's next render.
            //
            // Only the custom-cell branch gets a cached wrapper. The CellWrapper arrow below
            // is a fresh function on every memo run, and flexRender() makes that function the
            // cell's component type, so those cells remount whenever the memo recomputes.
            const cellFn =
                typeof customCell === 'function'
                    ? withDisplayComponentOverride(customCell, displayComponentId)
                    : (cellContext: CellContext<any, any>) => (
                          <CellWrapper
                              cellContext={cellContext}
                              fieldInfo={fieldInfo}
                              isCustomField={isCustomField}
                              displayComponentId={displayComponentId}
                          />
                      );

            return columnHelper.accessor(fieldInfo.name as any, {
                id: fieldInfo.name,
                meta: {
                    fieldInfo,
                    isCustomField,
                    displayComponentId,
                    // The default cell of a Boolean is a StatusBadge. A declared inset lines the
                    // header up with the badge text while the skeleton shows too, so the column
                    // does not widen when the rows arrive.
                    ...(fieldInfo.type === 'Boolean' && typeof customCell !== 'function'
                        ? { contentInset: 'status-badge' as const }
                        : {}),
                    ...(typeof customCell === 'function' ? { hasCustomCell: true } : {}),
                    ...(meta ?? {}),
                },
                enableColumnFilter,
                enableSorting: fieldInfo.isScalar && enableSorting,
                // Filtering is done on the server side, but we set this to 'equalsString' because
                // otherwise the TanStack Table with apply an "auto" function which somehow
                // prevents certain filters from working.
                filterFn: 'equalsString',
                cell: cellFn,
                header: headerContext => {
                    return (
                        <DataTableColumnHeader headerContext={headerContext} customConfig={customConfig} />
                    );
                },
                ...customConfigRest,
            });
        });

        let finalColumns = queryBasedColumns.filter(column => column !== null);

        for (const [id, column] of Object.entries(additionalColumns ?? {})) {
            if (!id) {
                throw new Error('Column id is required');
            }
            const displayComponentId = getDisplayComponentId(id);

            finalColumns.push(
                columnHelper.accessor(id as any, {
                    enableColumnFilter: false,
                    ...column,
                    // Outside a page block there is no registry key, so the column keeps its own
                    // `cell`, or TanStack's default when it has none.
                    ...(displayComponentId
                        ? {
                              cell: withDisplayComponentOverride(
                                  column.cell ?? renderDefaultCell,
                                  displayComponentId,
                              ),
                          }
                        : {}),
                    id,
                }),
            );
        }

        if (defaultColumnOrder) {
            // ensure the columns with ids matching the items in defaultColumnOrder
            // appear as the first columns in sequence, and leave the remainder in the
            // existing order
            const orderedColumns = finalColumns
                .filter(column => column.id && defaultColumnOrder.includes(column.id as any))
                .sort(
                    (a, b) =>
                        defaultColumnOrder.indexOf(a.id as any) - defaultColumnOrder.indexOf(b.id as any),
                );
            const remainingColumns = finalColumns.filter(
                column => !column.id || !defaultColumnOrder.includes(column.id as any),
            );
            finalColumns = [...orderedColumns, ...remainingColumns];
        }

        if (includeActionsColumn && (rowActions || deleteMutation || bulkActions)) {
            const rowActionColumn = getRowActions(rowActions, deleteMutation, allBulkActions);
            if (rowActionColumn) {
                finalColumns.push(rowActionColumn);
            }
        }

        if (includeSelectionColumn) {
            // Add the row selection column, following the v2 data-table molecule's
            // selection treatment: the checkbox is floated over a zero-width cell
            // and stays hidden until the row is hovered, keyboard-focused, or
            // carries a checked/indeterminate state — so an idle table reads as
            // content, not a selection grid. A device without hover shows it
            // always. The gutter it needs is folded into the leading data
            // column's left padding by the DataTable renderer, so an empty
            // selection reserves no visible column.
            finalColumns.unshift({
                id: 'selection',
                accessorKey: 'selection',
                header: ({ table }) => (
                    <Checkbox
                        className="absolute top-1/2 left-2 z-10 -translate-y-1/2 opacity-0 transition-opacity group-hover/header-row:opacity-100 focus-visible:opacity-100 data-checked:opacity-100 data-indeterminate:opacity-100 [@media(hover:none)]:opacity-100"
                        checked={table.getIsAllPageRowsSelected()}
                        indeterminate={table.getIsSomePageRowsSelected() && !table.getIsAllPageRowsSelected()}
                        onCheckedChange={checked => table.toggleAllPageRowsSelected(!!checked)}
                        aria-label={t`Select all rows`}
                    />
                ),
                enableColumnFilter: false,
                enableHiding: false,
                cell: ({ row }) => {
                    return (
                        <Checkbox
                            className="absolute top-1/2 left-2 z-10 -translate-y-1/2 opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100 data-checked:opacity-100 not-data-disabled:[@media(hover:none)]:opacity-100"
                            checked={row.getIsSelected()}
                            disabled={!row.getCanSelect()}
                            onCheckedChange={checked => row.toggleSelected(!!checked)}
                            aria-label={t`Select row`}
                        />
                    );
                },
            });
        }

        return { columns: finalColumns, customFieldColumnNames };
        // `pageId` and `pageBlock?.blockId` are dependencies because they form the display
        // component registry key, so a column generated under one page or block must not be
        // reused under another.
    }, [
        fields,
        customizeColumns,
        rowActions,
        deleteMutation,
        additionalColumns,
        defaultColumnOrder,
        pageId,
        pageBlock?.blockId,
    ]);

    return { columns, customFieldColumnNames };
}

function getRowActions(
    rowActions?: RowAction<any>[],
    deleteMutation?: TypedDocumentNode<any, any>,
    bulkActionGroups?: BulkActionGroup[],
): AccessorKeyColumnDef<any> | undefined {
    const hasRowActions = rowActions && rowActions.length > 0;
    const hasBulkActions = bulkActionGroups?.some(g => g.actions.length > 0);

    return {
        id: 'actions',
        accessorKey: 'actions',
        header: () => <Trans>Actions</Trans>,
        // The row's spare width goes to the columns without a width, the same while
        // the rows load and once they arrive.
        meta: { width: SHRINK_TO_CONTENT },
        enableColumnFilter: false,
        enableHiding: false,
        cell: ({ row, table }) => {
            return (
                <BulkActionMenu>
                    <RowActionsTrigger entity={row.original} />
                    <BulkActionMenuContent className="min-w-56">
                        {hasRowActions && (
                            <DropdownMenuGroup>
                                {rowActions.map((action, index) => (
                                    <DropdownMenuItem
                                        onClick={() => action.onClick?.(row)}
                                        key={`${action.label}-${index}`}
                                    >
                                        {action.label}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuGroup>
                        )}
                        {hasBulkActions &&
                            bulkActionGroups?.map((group, groupIndex) => {
                                if (group.actions.length === 0) return null;
                                const showSeparator = hasRowActions || groupIndex > 0;
                                return (
                                    <div key={`group-${groupIndex}`}>
                                        {showSeparator && <DropdownMenuSeparator />}
                                        <DropdownMenuGroup>
                                            {group.label && (
                                                <DropdownMenuLabel>{group.label}</DropdownMenuLabel>
                                            )}
                                            {group.actions.map((action, index) => (
                                                <action.component
                                                    key={`bulk-action-${groupIndex}-${index}`}
                                                    selection={[row.original]}
                                                    selectedRowIds={[row.id]}
                                                    missingRowIds={[]}
                                                    table={table}
                                                />
                                            ))}
                                        </DropdownMenuGroup>
                                    </div>
                                );
                            })}
                        {deleteMutation && (hasRowActions || hasBulkActions) && <DropdownMenuSeparator />}
                        {deleteMutation && (
                            <DropdownMenuGroup>
                                <DeleteMutationRowAction deleteMutation={deleteMutation} row={row} />
                            </DropdownMenuGroup>
                        )}
                    </BulkActionMenuContent>
                </BulkActionMenu>
            );
        },
    };
}

// String fields that hold an identifier a user copies into other places.
export const IDENTIFIER_FIELD_NAMES = new Set(['code', 'slug', 'sku', 'couponCode', 'token']);

type CellRenderer = (cellContext: CellContext<any, any>) => ReactNode;

// Copied from @tanstack/table-core 8.21 `_getDefaultColumnDef`, used when an additional
// column supplies no `cell` of its own. Setting it explicitly means a `defaultColumn.cell`
// passed to the table does not reach these columns, and an upgrade of TanStack's own default
// does not either.
const renderDefaultCell: CellRenderer = cellContext => cellContext.renderValue()?.toString?.() ?? null;

/**
 * The value handed to a display component. A custom field's value is not on the row itself,
 * so it is read from `row.original.customFields` instead. The CellWrapper path and the
 * withDisplayComponentOverride path both need this fallback, so it lives in one function.
 */
function RowActionsTrigger({ entity }: Readonly<{ entity: unknown }>) {
    const { t } = useLingui();
    const rowLabel = getRowLabel(entity);
    return (
        <DropdownMenuTrigger
            render={
                <Button
                    variant="ghost"
                    size="icon-sm"
                    data-testid="dt-row-actions-trigger"
                    aria-label={rowLabel ? t`Actions for ${rowLabel}` : t`Row actions`}
                />
            }
        >
            <EllipsisIcon />
        </DropdownMenuTrigger>
    );
}

function resolveCellValue(
    cellContext: CellContext<any, any>,
    isCustomField: boolean | undefined,
    fieldName: string | undefined,
): any {
    const { cell, row } = cellContext;
    return (
        cell.getValue() ??
        (isCustomField ? (row.original as any)?.customFields?.[fieldName as string] : undefined)
    );
}

const overrideCellCache = new WeakMap<CellRenderer, Map<string, CellRenderer>>();
const stringOverrideCellCache = new Map<string, CellRenderer>();

/**
 * Wraps a cell so that a component registered via addDisplayComponent() is looked up when
 * the cell renders, not when the column is generated. A lookup at generation time would
 * keep a stale answer for as long as the column memo is reused.
 *
 * TanStack's flexRender() renders a function cell as a component, so the wrapper's identity
 * is its component type. Wrappers are cached per cell and key so that a stable `cell`
 * yields a stable wrapper, and the cell does not unmount when the column memo recomputes.
 */
function withDisplayComponentOverride(
    cell: ColumnDef<any>['cell'],
    displayComponentId: string | undefined,
): ColumnDef<any>['cell'] {
    if (!displayComponentId) {
        return cell;
    }
    const render = (cellContext: CellContext<any, any>, fallback: ColumnDef<any>['cell']) => {
        const RegisteredDisplayComponent = getDisplayComponent(displayComponentId);
        if (RegisteredDisplayComponent) {
            const { column } = cellContext;
            const value = resolveCellValue(
                cellContext,
                (column.columnDef.meta as { isCustomField?: boolean } | undefined)?.isCustomField,
                column.id,
            );
            return <RegisteredDisplayComponent value={value} {...cellContext} />;
        }
        return flexRender(fallback, cellContext);
    };
    // A string cell is cached too: once a display component is registered, the wrapper is the
    // component type above it, and a fresh wrapper would remount it on every memo run.
    if (typeof cell !== 'function') {
        const stringKey = `${displayComponentId}\u0000${String(cell)}`;
        let wrappedString = stringOverrideCellCache.get(stringKey);
        if (!wrappedString) {
            wrappedString = (cellContext: CellContext<any, any>) => render(cellContext, cell);
            stringOverrideCellCache.set(stringKey, wrappedString);
        }
        return wrappedString;
    }
    let byKey = overrideCellCache.get(cell);
    if (!byKey) {
        byKey = new Map();
        overrideCellCache.set(cell, byKey);
    }
    let wrapped = byKey.get(displayComponentId);
    if (!wrapped) {
        wrapped = (cellContext: CellContext<any, any>) => render(cellContext, cell);
        byKey.set(displayComponentId, wrapped);
    }
    return wrapped;
}

/** As tall as a date, so that a row has the same height with and without one. */
function EmptyDate() {
    return (
        <div className="flex flex-col" aria-hidden="true">
            <span className="h-lh text-sm" />
            <span className="h-lh text-xs" />
        </div>
    );
}

function DefaultDisplayComponent({ value, fieldInfo }: { value: any; fieldInfo: FieldInfo }) {
    // Before the empty check: without an image, the asset display draws its placeholder.
    if (fieldInfo.type === 'Asset') {
        return <DisplayComponent id="vendure:asset" value={value} />;
    }
    // Any other empty cell stays blank.
    if (value === null || value === undefined || value === '') {
        return isDateField(fieldInfo) ? <EmptyDate /> : null;
    }
    if (fieldInfo.list && Array.isArray(value) && fieldInfo.isScalar) {
        return value.join(', ');
    }
    if ((fieldInfo.type === 'DateTime' && typeof value === 'string') || value instanceof Date) {
        return <DisplayComponent id="vendure:dateTime" value={value} />;
    }
    if (fieldInfo.type === 'Boolean') {
        if (fieldInfo.name === 'enabled') {
            return <DisplayComponent id="vendure:booleanBadge" value={value} />;
        } else {
            return <DisplayComponent id="vendure:booleanYesNoBadge" value={value} />;
        }
    }
    if (fieldInfo.type === 'String' && !fieldInfo.list && IDENTIFIER_FIELD_NAMES.has(fieldInfo.name)) {
        return <IdentifierDisplay value={value} />;
    }
    if (value !== null && typeof value === 'object') {
        return <DisplayComponent id="vendure:json" value={value} />;
    }
    return value;
}

/**
 * A cell wrapper component for columns without custom cell functions.
 * Handles default display logic including custom display components and field-type-based rendering.
 */
const CellWrapper = memo(function CellWrapper({
    cellContext,
    fieldInfo,
    isCustomField,
    displayComponentId,
}: {
    cellContext: CellContext<any, any>;
    fieldInfo: FieldInfo;
    isCustomField: boolean;
    displayComponentId?: string;
}) {
    const value = resolveCellValue(cellContext, isCustomField, fieldInfo.name);

    const CustomDisplayComponent = displayComponentId && getDisplayComponent(displayComponentId);

    if (CustomDisplayComponent) {
        return <CustomDisplayComponent value={value} {...cellContext} />;
    }
    return <DefaultDisplayComponent value={value} fieldInfo={fieldInfo} />;
});

function DeleteMutationRowAction({
    deleteMutation,
    row,
}: Readonly<{
    deleteMutation: TypedDocumentNode<any, any>;
    row: Row<{ id: string }>;
}>) {
    const { refetchPaginatedList } = usePaginatedList();
    const { t } = useLingui();

    // Inspect the mutation variables to determine if it expects 'id' or 'ids'
    const mutationVariables = getOperationVariablesFields(deleteMutation);
    const hasIdsParameter = mutationVariables.some(field => field.name === 'ids');

    // Inside a LocalScopeProvider, the row is deleted in the scope the list reads
    const requestHeaders = useLocalScope()?.requestHeaders;
    const { mutate: deleteMutationFn } = useMutation({
        mutationFn: (variables: Record<string, unknown>) =>
            api.mutate(deleteMutation, variables, requestHeaders),
        onSuccess: (result: {
            [key: string]:
                | { result: 'DELETED' | 'NOT_DELETED'; message: string }
                | {
                      result: 'DELETED' | 'NOT_DELETED';
                      message: string;
                  }[];
        }) => {
            const unwrappedResult = Object.values(result)[0];
            // Handle both single result and array of results
            const resultToCheck = Array.isArray(unwrappedResult) ? unwrappedResult[0] : unwrappedResult;
            if (resultToCheck.result === 'DELETED') {
                refetchPaginatedList();
                toast.success(t`Deleted successfully`);
            } else {
                toast.error(t`Failed to delete`, {
                    description: resultToCheck.message,
                });
            }
        },
        onError: (err: Error) => {
            toast.error(t`Failed to delete`, {
                description: err.message,
            });
        },
    });
    const name = (row.original as { name?: unknown }).name;
    return (
        <DataTableBulkActionItem
            variant="destructive"
            icon={TrashIcon}
            label={<Trans>Delete</Trans>}
            confirmationTitle={
                typeof name === 'string' && name ? (
                    <Trans>Delete "{name}"?</Trans>
                ) : (
                    <Trans>Delete this item?</Trans>
                )
            }
            confirmationText={<Trans>This cannot be undone.</Trans>}
            confirmLabel={<Trans>Delete</Trans>}
            onClick={() => {
                // Pass variables based on what the mutation expects
                if (hasIdsParameter) {
                    deleteMutationFn({ ids: [row.original.id] });
                } else {
                    // Fallback to single id if we can't determine the format
                    deleteMutationFn({ id: row.original.id });
                }
            }}
        />
    );
}
