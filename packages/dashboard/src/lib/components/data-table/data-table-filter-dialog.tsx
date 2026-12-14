import { Button } from '@/vdb/components/ui/button.js';
import {
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { getEnumValues } from '@/vdb/framework/document-introspection/get-document-structure.js';
import { useDynamicTranslations } from '@/vdb/hooks/use-dynamic-translations.js';
import { Trans } from '@lingui/react/macro';
import { Column } from '@tanstack/react-table';
import { useState } from 'react';

import { DataTableBooleanFilter } from './filters/data-table-boolean-filter.js';
import { DataTableDateTimeFilter } from './filters/data-table-datetime-filter.js';
import { DataTableEnumFilter } from './filters/data-table-enum-filter.js';
import { DataTableIdFilter } from './filters/data-table-id-filter.js';
import { DataTableNumberFilter } from './filters/data-table-number-filter.js';
import { DataTableStringFilter } from './filters/data-table-string-filter.js';
import { ColumnDataType } from './types.js';

export interface DataTableFilterDialogProps {
    column: Column<any>;
    onEnter?: () => void;
}

export function DataTableFilterDialog({ column, onEnter }: Readonly<DataTableFilterDialogProps>) {
    const { getTranslatedFieldName } = useDynamicTranslations();
    const columnName = getTranslatedFieldName(column.id);
    return (
        <DialogContent>
            <DialogHeader>
                <DialogTitle>
                    <Trans>Filter by {columnName}</Trans>
                </DialogTitle>
                <DialogDescription className="sr-only">
                    <Trans>Set filter criteria for the {columnName} column</Trans>
                </DialogDescription>
            </DialogHeader>
            {/* The key covers a column picked while the dialog is still closing, before the unmount. */}
            <FilterForm key={column.id} column={column} onEnter={onEnter} />
        </DialogContent>
    );
}

/**
 * Holds the unapplied edit. `DialogContent` unmounts its children when the dialog closes, so an
 * edit that is not applied is discarded, and the next one starts from the column's applied value.
 */
function FilterForm({ column, onEnter }: Readonly<DataTableFilterDialogProps>) {
    const columnFilter = column.getFilterValue() as Record<string, string> | undefined;
    const [filter, setFilter] = useState(columnFilter);

    const columnDataType = (column.columnDef.meta as any)?.fieldInfo?.type as ColumnDataType;
    const enumValues = getEnumValues(columnDataType);
    const isEmpty = !filter || Object.keys(filter).length === 0;
    const setFilterOnColumn = () => column.setFilterValue(filter);
    const handleEnter = (e: React.KeyboardEvent<any>) => {
        if (e.key === 'Enter' && !isEmpty) {
            setFilterOnColumn();
            onEnter?.();
        }
    };
    return (
        <>
            {/* Not around the footer: Enter on a button there only presses that button. */}
            <div className="contents" onKeyDown={handleEnter}>
                {columnDataType === 'String' ? (
                    <DataTableStringFilter value={filter} onChange={e => setFilter(e)} />
                ) : columnDataType === 'Int' || columnDataType === 'Float' ? (
                    <DataTableNumberFilter value={filter} onChange={e => setFilter(e)} mode="number" />
                ) : columnDataType === 'DateTime' ? (
                    <DataTableDateTimeFilter value={filter} onChange={e => setFilter(e)} />
                ) : columnDataType === 'Boolean' ? (
                    <DataTableBooleanFilter value={filter} onChange={e => setFilter(e)} />
                ) : columnDataType === 'ID' ? (
                    <DataTableIdFilter value={filter} onChange={e => setFilter(e)} />
                ) : columnDataType === 'Money' ? (
                    <DataTableNumberFilter value={filter} onChange={e => setFilter(e)} mode="money" />
                ) : enumValues ? (
                    <DataTableEnumFilter value={filter} options={enumValues} onChange={e => setFilter(e)} />
                ) : null}
            </div>
            <DialogFooter>
                {columnFilter && (
                    <DialogClose
                        render={
                            <Button
                                type="button"
                                variant="ghost"
                                className="sm:mr-auto"
                                onClick={() => column.setFilterValue(undefined)}
                            />
                        }
                    >
                        <Trans>Clear filter</Trans>
                    </DialogClose>
                )}
                <DialogClose render={<Button type="button" variant="outline" />}>
                    <Trans>Cancel</Trans>
                </DialogClose>
                <DialogClose
                    render={<Button type="button" disabled={isEmpty} onClick={() => setFilterOnColumn()} />}
                >
                    <Trans>Apply filter</Trans>
                </DialogClose>
            </DialogFooter>
        </>
    );
}
