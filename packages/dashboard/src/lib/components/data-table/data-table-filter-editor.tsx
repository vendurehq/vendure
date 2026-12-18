import { Dialog } from '@/vdb/components/ui/dialog.js';
import { Column } from '@tanstack/react-table';
import { useState } from 'react';

import { DataTableFilterDialog } from './data-table-filter-dialog.js';

/**
 * @description
 * The editor of an applied column filter: the filter dialog, opened from the
 * filter's chip.
 *
 * @docsCategory list-views
 * @since 4.0.0
 */
export function DataTableFilterEditor({
    column,
    open,
    onOpenChange,
}: Readonly<{
    column: Column<any> | undefined;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}>) {
    // A chip can open its dialog again while the dialog is still closing, before the cancelled
    // edit is unmounted. The key gives each opening a new dialog.
    const [wasOpen, setWasOpen] = useState(open);
    const [openCount, setOpenCount] = useState(0);
    if (open !== wasOpen) {
        setWasOpen(open);
        if (open) setOpenCount(openCount + 1);
    }
    if (!column) return null;
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DataTableFilterDialog key={openCount} column={column} onEnter={() => onOpenChange(false)} />
        </Dialog>
    );
}
