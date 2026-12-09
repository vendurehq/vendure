import type { ColumnDefWithMetaDependencies } from '@/vdb/components/shared/paginated-list-data-table.js';
import { DataDisplayComponent } from '@/vdb/framework/component-registry/component-registry.js';
import { Table } from '@tanstack/react-table';
import { CellContext, ColumnOrderState, VisibilityState } from '@tanstack/table-core';
import { DocumentNode } from 'graphql';
import React from 'react';

export type DataTableDisplayComponent = DataDisplayComponent<CellContext<any, any>>;

/**
 * @description
 * Allows you to define custom display components for specific columns in data tables.
 * The pageId is already defined in the data table extension, so only the column name is needed.
 *
 * @docsCategory extensions-api
 * @docsPage DataTables
 * @since 3.4.0
 */
export interface DashboardDataTableDisplayComponent {
    /**
     * @description
     * The name of the column where this display component should be used.
     */
    column: string;
    /**
     * @description
     * The React component that will be rendered as the display.
     * It receives the TanStack Table `CellContext`, including `value`, `cell`, `row`, and `table`.
     */
    component: DataTableDisplayComponent;
}

export type BulkActionContext<Item extends { id: string } & Record<string, any>> = {
    selection: Item[];
    table: Table<Item>;
};

export type BulkActionComponent<Item extends { id: string } & Record<string, any>> = React.FunctionComponent<
    BulkActionContext<Item>
>;

/**
 * @description
 * A bulk action is a component that will be rendered in the bulk actions dropdown.
 *
 * The component receives the following props:
 *
 * - `selection`: The selected row or rows
 * - `table`: A reference to the TanStack Table instance powering the list
 *
 * The `table` object can be used to clear row selection after the action completes.
 *
 * @example
 * ```tsx
 * import { BulkActionComponent, DataTableBulkActionItem, usePaginatedList } from '\@vendure/dashboard'
 *
 * // This is an example of a bulk action that shows some typical
 * // uses of the provided props
 * export const MyBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
 *   const { refetchPaginatedList } = usePaginatedList()
 *
 *   const doTheAction = async () => {
 *     // Actual logic of the action
 *     // goes here...
 *
 *     // On success, we refresh the list
 *     refetchPaginatedList()
 *     // and un-select any selected rows in the table
 *     table.resetRowSelection()
 *   }
 *
 *  return (
 *    <DataTableBulkActionItem
 *      onClick={doTheAction}
 *      label={<Trans>Delete</Trans>}
 *      confirmationText={<Trans>Are you sure?</Trans>}
 *      icon={Check}
 *      className="text-destructive"
 *    />
 *  )
 * }
 * ```
 *
 * For the common action of deletion, we provide a ready-made helper component:
 *
 * @example
 * ```tsx
 * import { BulkActionComponent, DeleteProductsBulkAction } from '\@vendure/dashboard'
 *
 * // Define the BulkAction component. This one uses
 * // a built-in wrapper for "delete" actions, which includes
 * // a confirmation dialog.
 * export const DeleteProductsBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
 *     return (
 *         <DeleteBulkAction
 *             mutationDocument={deleteProductsDocument}
 *             entityName="products"
 *             requiredPermissions={['DeleteCatalog', 'DeleteProduct']}
 *             selection={selection}
 *             table={table}
 *         />
 *     )
 * }
 * ```
 *
 * @docsCategory list-views
 * @docsPage bulk-actions
 * @since 3.4.0
 */
export type BulkAction = {
    /**
     * @description
     * Optional order number to control the position of this bulk action in the dropdown.
     * A larger number will appear lower in the list.
     */
    order?: number;
    /**
     * @description
     * The React component that will be rendered as the bulk action item.
     */
    component: BulkActionComponent<any>;
};

/**
 * @description
 * A group of bulk actions that are visually separated in the dropdown menu.
 * Optionally includes a translatable label rendered as a `DropdownMenuLabel`.
 *
 * @docsCategory list-views
 * @docsPage bulk-actions
 * @since 3.4.0
 */
export type BulkActionGroup = {
    /**
     * @description
     * Optional label rendered as a `DropdownMenuLabel` at the top of the group.
     */
    label?: React.ReactNode;
    /**
     * @description
     * The bulk actions in this group.
     */
    actions: BulkAction[];
};

/**
 * @description
 * Bulk actions input supports three formats:
 *
 * 1. **Flat array** (backwards compatible): `BulkAction[]` — all actions in one group.
 * 2. **Array of arrays**: `BulkAction[][]` — each inner array is a visually separated group.
 * 3. **Array of groups**: `BulkActionGroup[]` — groups with optional labels.
 *
 * Formats 2 and 3 can be mixed in the same array.
 *
 * @example
 * ```tsx
 * // Flat (single group, backwards compatible)
 * bulkActions={[
 *   { component: AssignBulkAction },
 *   { component: DeleteBulkAction },
 * ]}
 *
 * // Grouped with labels
 * bulkActions={[
 *   [
 *     { component: AssignBulkAction },
 *     { component: DuplicateBulkAction },
 *   ],
 *   { label: <Trans>Danger zone</Trans>, actions: [
 *     { component: DeleteBulkAction },
 *   ]},
 * ]}
 * ```
 *
 * @docsCategory list-views
 * @docsPage bulk-actions
 * @since 3.4.0
 */
export type BulkActionsInput = BulkAction[] | Array<BulkAction[] | BulkActionGroup>;

/**
 * @description
 * Allows you to define default view options (currently column visibility and order) for data tables in the dashboard.
 */
export type DashboardDataTableViewOptionDefaults = {
    columnVisibility?: VisibilityState;
    columnOrder?: ColumnOrderState;
};

/**
 * @description
 * This allows you to customize aspects of existing data tables in the dashboard.
 *
 * @docsCategory extensions-api
 * @docsPage DataTables
 * @since 3.4.0
 */
export interface DashboardDataTableExtensionDefinition {
    /**
     * @description
     * The ID of the page where the data table is located, e.g. `'product-list'`, `'order-list'`.
     */
    pageId: string;
    /**
     * @description
     * The ID of the data table block. Defaults to `'list-table'`, which is the default blockId
     * for the standard list pages. However, some other pages may use a different blockId,
     * such as `'product-variants-table'` on the `'product-detail'` page.
     */
    blockId?: string;
    /**
     * @description
     * An array of additional bulk actions that will be available on the data table.
     */
    bulkActions?: BulkAction[];
    /**
     * @description
     * Allows you to extend the list document for the data table.
     */
    extendListDocument?: string | DocumentNode | (() => DocumentNode | string);
    /**
     * @description
     * Custom display components for specific columns in the data table.
     */
    displayComponents?: DashboardDataTableDisplayComponent[];
    /**
     * @description
     * Allows you to add additional columns to the data table that are not backed by a field
     * of the queried entity. Use this to render computed columns built from nested relation
     * data, such as the SKU of a product variant on an order line.
     *
     * @example
     * ```ts
     * import { defineDashboardExtension, useLingui } from '@vendure/dashboard'
     *
     * defineDashboardExtension({
     *     dataTables: [
     *         {
     *             pageId: 'order-detail',
     *             blockId: 'order-table',
     *             additionalColumns: {
     *                 sku: {
     *                     header: () => {
     *                         const { i18n } = useLingui()
     *                         return i18n._('SKU')
     *                     },
     *                     cell: ({ row }) => row.original.productVariant?.sku,
     *                 },
     *             },
     *         },
     *     ],
     * })
     * ```
     *
     * Registrations are scoped to pageId and blockId (default: `list-table`). Later
     * extensions override earlier columns with the same id and built-in additional
     * columns. A matching query column is replaced, so ids remain unique.
     * Referenced data must already be selected by the table query. Column visibility
     * follows the table defaults and saved user preferences hidden columns can be
     * enabled through column settings.
     *
     * @docsCategory extensions-api
     * @docsPage DataTables
     * @since 3.9.0
     */
    additionalColumns?: Record<string, ColumnDefWithMetaDependencies<any>>;
    /**
     * @description
     * Initial column visibility and order for this data table. These are
     * applied as defaults before the user has interacted with the column
     * settings — once a user customizes their view, their saved preferences
     * take precedence over these values.
     *
     * Use this to surface a custom field as a visible column out of the box,
     * or to hide a column from a list view by default.
     */
    viewOptionDefaults?: DashboardDataTableViewOptionDefaults;
}
