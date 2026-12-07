import { BulkActionMenu, BulkActionMenuContent } from '@/vdb/components/data-table/bulk-action-menu.js';
import { useAllBulkActions } from '@/vdb/components/data-table/use-all-bulk-actions.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import { BulkActionsInput } from '@/vdb/framework/extension-api/types/index.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Table } from '@tanstack/react-table';
import { ChevronDown, X } from 'lucide-react';
import { useRef } from 'react';

interface DataTableBulkActionsProps<TData> {
    table: Table<TData>;
    bulkActions: BulkActionsInput;
    selectedItems?: TData[];
    /**
     * The id of every selected row, loaded or not. Defaults to the table's row
     * selection state.
     */
    selectedRowIds?: string[];
}

// The data-table components assume row data carries an `id`; this keeps that
// assumption (and its cast) in one place.
export function getRowItemId(item: unknown): string {
    return String((item as { id: string | number }).id);
}

export function resolveSelectedItems<TData>(
    table: Table<TData>,
    selectedItemsCache: Map<string, TData>,
    selectedItems?: TData[],
) {
    selectedItems?.forEach(item => {
        selectedItemsCache.set(getRowItemId(item), item);
    });

    return Object.keys(table.getState().rowSelection)
        .map(key => {
            try {
                const row = table.getRow(key);
                if (row) {
                    selectedItemsCache.set(key, row.original);
                    return row.original;
                }
            } catch (error) {
                // The row may be selected on a different page.
            }
            return selectedItemsCache.get(key);
        })
        .filter((item): item is TData => item !== undefined);
}

/**
 * The selected ids with no row in `selection`: rows on another page, or rows
 * restored from storage before they load.
 */
export function getMissingRowIds<TData>(selectedRowIds: string[], selection: TData[]): string[] {
    const loaded = new Set(selection.map(item => getRowItemId(item)));
    return selectedRowIds.filter(id => !loaded.has(id));
}

export function DataTableBulkActions<TData>({
    table,
    bulkActions,
    selectedItems,
    selectedRowIds: selectedRowIdsProp,
}: Readonly<DataTableBulkActionsProps<TData>>) {
    const allBulkActionGroups = useAllBulkActions(bulkActions);
    const { t } = useLingui();

    // Cache to store selected items across page changes.
    // This component is always mounted (not conditionally rendered)
    // so the cache survives page navigation.
    const selectedItemsCache = useRef<Map<string, TData>>(new Map());
    const rowSelection = table.getState().rowSelection;
    const selectedRowIds = selectedRowIdsProp ?? Object.keys(rowSelection).filter(id => rowSelection[id]);
    const hasSelection = selectedRowIds.length > 0;

    const selection = resolveSelectedItems(table, selectedItemsCache.current, selectedItems);
    const missingRowIds = getMissingRowIds(selectedRowIds, selection);

    if (!hasSelection) {
        return null;
    }

    const selectedCount = selectedRowIds.length;
    const hasActions = allBulkActionGroups.some(g => g.actions.length > 0);

    // The v2 data-table selection treatment: a plain row that takes the controls
    // row's place inside the card's header band while rows are selected (the
    // molecule owns the swap animation and the band chrome). Select-all lives on
    // the table header checkbox, so the bar only carries the count, the actions
    // menu and a clear control.
    return (
        <div
            role="toolbar"
            aria-label={t`Bulk actions`}
            data-slot="data-table-bulk-actions"
            className="flex flex-wrap items-center gap-2"
        >
            <span className="text-sm font-medium">
                <Trans>{selectedCount} selected</Trans>
            </span>
            <BulkActionMenu>
                <DropdownMenuTrigger render={<Button variant="outline" />}>
                    <Trans>Actions</Trans>
                    <ChevronDown className="ml-1 h-4 w-4" />
                </DropdownMenuTrigger>
                <BulkActionMenuContent className="min-w-56">
                    {hasActions ? (
                        allBulkActionGroups.map((group, groupIndex) => {
                            if (group.actions.length === 0) return null;
                            return (
                                <div key={`group-${groupIndex}`}>
                                    {groupIndex > 0 && <DropdownMenuSeparator />}
                                    <DropdownMenuGroup>
                                        {group.label && <DropdownMenuLabel>{group.label}</DropdownMenuLabel>}
                                        {group.actions.map((action, index) => (
                                            <action.component
                                                key={`bulk-action-${groupIndex}-${index}`}
                                                selection={selection}
                                                selectedRowIds={selectedRowIds}
                                                missingRowIds={missingRowIds}
                                                table={table}
                                            />
                                        ))}
                                    </DropdownMenuGroup>
                                </div>
                            );
                        })
                    ) : (
                        <DropdownMenuItem disabled>
                            <Trans>No actions available</Trans>
                        </DropdownMenuItem>
                    )}
                </BulkActionMenuContent>
            </BulkActionMenu>
            {/* Below 50rem the label hides and the icon stays. The bar then fits
                beside the search and filter tools (about 24rem) on one line, or
                above them once they wrap, so selecting a row moves nothing. */}
            <Button variant="ghost" onClick={() => table.resetRowSelection()}>
                <X className="h-4 w-4" />
                <span className="@max-[50rem]/table:sr-only">
                    <Trans>Reset selection</Trans>
                </span>
            </Button>
        </div>
    );
}
