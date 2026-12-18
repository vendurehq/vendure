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
import { useRef, useState } from 'react';

import { DataTableBooleanFilter } from './filters/data-table-boolean-filter.js';
import { DataTableDateTimeFilter } from './filters/data-table-datetime-filter.js';
import { DataTableEnumFilter } from './filters/data-table-enum-filter.js';
import { DataTableIdFilter } from './filters/data-table-id-filter.js';
import { DataTableNumberFilter } from './filters/data-table-number-filter.js';
import { DataTableStringFilter } from './filters/data-table-string-filter.js';
import { ColumnDataType } from './types.js';

type FilterValue = Record<string, any>;

export interface DataTableFilterDialogProps {
    column: Column<any>;
    onEnter?: () => void;
}

export function DataTableFilterDialog({ column, onEnter }: Readonly<DataTableFilterDialogProps>) {
    const { getTranslatedFieldName } = useDynamicTranslations();
    const columnName = getTranslatedFieldName(column.id);
    const applyButtonRef = useRef<HTMLButtonElement>(null);
    // Enter applies the filter from a text field only. On a button, a select or the calendar it
    // keeps its own meaning. Popups inside the dialog bubble their events here through React.
    const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
        const isInField = e.target instanceof HTMLInputElement && e.currentTarget.contains(e.target);
        if (e.key !== 'Enter' || !isInField || e.defaultPrevented || e.nativeEvent.isComposing) {
            return;
        }
        if (applyButtonRef.current && !applyButtonRef.current.disabled) {
            applyButtonRef.current.click();
            onEnter?.();
        }
    };
    return (
        <DialogContent onKeyDown={handleKeyDown}>
            <DialogHeader>
                <DialogTitle>
                    <Trans>Filter by {columnName}</Trans>
                </DialogTitle>
                <DialogDescription className="sr-only">
                    <Trans>Set filter criteria for the {columnName} column</Trans>
                </DialogDescription>
            </DialogHeader>
            {/* The key covers a column picked while the dialog is still closing, before the unmount. */}
            <FilterForm key={column.id} column={column} applyButtonRef={applyButtonRef} />
        </DialogContent>
    );
}

/**
 * Holds the unapplied edit. `DialogContent` unmounts its children when the dialog closes, so an
 * edit that is not applied is discarded, and the next one starts from the column's applied value.
 */
function FilterForm({
    column,
    applyButtonRef,
}: Readonly<{ column: Column<any>; applyButtonRef: React.Ref<HTMLButtonElement> }>) {
    const columnFilter = column.getFilterValue() as FilterValue | undefined;
    const [filter, setFilter] = useState(columnFilter);
    const isEmpty = !filter || Object.keys(filter).length === 0;
    return (
        <>
            <FilterInput
                type={(column.columnDef.meta as any)?.fieldInfo?.type}
                value={filter}
                onChange={setFilter}
            />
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
                    render={
                        <Button
                            ref={applyButtonRef}
                            type="button"
                            disabled={isEmpty}
                            onClick={() => column.setFilterValue(filter)}
                        />
                    }
                >
                    <Trans>Apply filter</Trans>
                </DialogClose>
            </DialogFooter>
        </>
    );
}

function FilterInput({
    type,
    ...props
}: Readonly<{
    type: ColumnDataType;
    value: FilterValue | undefined;
    onChange: (filter: FilterValue) => void;
}>) {
    switch (type) {
        case 'String':
            return <DataTableStringFilter {...props} />;
        case 'Int':
        case 'Float':
            return <DataTableNumberFilter {...props} mode="number" />;
        case 'DateTime':
            return <DataTableDateTimeFilter {...props} />;
        case 'Boolean':
            return <DataTableBooleanFilter {...props} />;
        case 'ID':
            return <DataTableIdFilter {...props} />;
        case 'Money':
            return <DataTableNumberFilter {...props} mode="money" />;
        default: {
            const enumValues = getEnumValues(type);
            return enumValues ? <DataTableEnumFilter {...props} options={enumValues} /> : null;
        }
    }
}
