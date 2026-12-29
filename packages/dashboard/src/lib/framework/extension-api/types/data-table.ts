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

/**
 * @description
 * The props a {@link BulkActionComponent} receives.
 *
 * @docsCategory list-views
 * @docsPage bulk-actions
 */
export type BulkActionContext<Item extends { id: string } & Record<string, any>> = {
    /**
     * @description
     * The selected rows the table has loaded. A selection can span pages and can be
     * restored after a reload before its rows load, so this list can be shorter than
     * `selectedRowIds`. Use it to display rows, not to decide which rows an action runs on.
     */
    selection: Item[];
    /**
     * @description
     * The id of every selected row, loaded or not. An action that needs only ids
     * (delete, assign to a Sales Channel) runs on these.
     *
     * @since 4.0.0
     */
    selectedRowIds: string[];
    /**
     * @description
     * The selected ids that have no row in `selection`. An action that needs row data
     * must be disabled while this is not empty, or load these rows first.
     *
     * @since 4.0.0
     */
    missingRowIds: string[];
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
 * - `selection`: The selected rows the table has loaded
 * - `selectedRowIds`: The id of every selected row, also rows on other pages
 * - `missingRowIds`: The selected ids with no loaded row in `selection`
 * - `table`: A reference to the TanStack Table instance powering the list
 *
 * The `table` object can be used to clear row selection after the action completes.
 *
 * A list can show the rows of another Store than the Dashboard's, such as the Store which the
 * "Sold in" picker of the product list picked. The server then only finds those rows in that
 * Store. Send the action's requests with `useScopedApi()` instead of `api`, so they run in the
 * Store which lists the rows. Outside such a list, `useScopedApi()` returns `api`.
 *
 * @example
 * ```tsx
 * import {
 *     BulkActionComponent,
 *     DataTableBulkActionItem,
 *     usePaginatedList,
 *     useScopedApi,
 * } from '\@vendure/dashboard';
 *
 * // This is an example of a bulk action that shows some typical
 * // uses of the provided props
 * export const MyBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
 *   const { refetchPaginatedList } = usePaginatedList();
 *   // Runs in the Store of the list's rows
 *   const scopedApi = useScopedApi();
 *
 *   const doTheAction = async () => {
 *     // Actual logic of the action goes here, such as
 *     // await scopedApi.mutate(myMutationDocument, { ids: selection.map(row => row.id) });
 *
 *     // On success, we refresh the list
 *     refetchPaginatedList();
 *     // and un-select any selected rows in the table
 *     table.resetRowSelection();
 *   };
 *
 *  return (
 *    <DataTableBulkActionItem
 *      onClick={doTheAction}
 *      label={<Trans>Delete</Trans>}
 *      confirmationText={<Trans>Are you sure?</Trans>}
 *      icon={Check}
 *      className="text-destructive"
 *    />
 *  );
 * }
 * ```
 *
 * For the common action of deletion, we provide a ready-made helper component:
 *
 * @example
 * ```tsx
 * import { useLingui } from '\@lingui/react/macro';
 * import { BulkActionComponent } from '\@vendure/dashboard';
 * import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
 * import { deleteProductsDocument } from '../products.graphql.js';
 *
 * // Define the BulkAction component. This one uses
 * // a built-in wrapper for "delete" actions, which includes
 * // a confirmation dialog.
 * export const DeleteProductsBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
 *     const { t } = useLingui();
 *     return (
 *         <DeleteBulkAction
 *             mutationDocument={deleteProductsDocument}
 *             entityName={t`products`}
 *             requiredPermissions={['DeleteCatalog', 'DeleteProduct']}
 *             selection={selection}
 *             table={table}
 *         />
 *     );
 * };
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
