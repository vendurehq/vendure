import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { Trans } from '@lingui/react/macro';
import { useNavigate } from '@tanstack/react-router';
import { Table2Icon } from 'lucide-react';
import { ReactNode } from 'react';

import {
    canEditPrices,
    canOpenPriceEditor,
    MAX_SOURCE_IDS,
    priceEditorLink,
} from '../../utils/price-editor-search.js';

/** Whether the active role can open the price editor and change prices in it. */
export function useCanEditInPriceEditor() {
    const { hasPermissions } = usePermissions();
    return canOpenPriceEditor(hasPermissions) && canEditPrices(hasPermissions);
}

interface EditPricesBulkActionItemProps {
    kind: 'products' | 'variants';
    ids: string[];
    /** Why the item is off when more than `MAX_SOURCE_IDS` ids are selected. */
    limitMessage: ReactNode;
}

/**
 * The "Edit prices" item of a bulk action menu. It opens the price editor on the selected products
 * or variants, and is hidden for a role that cannot change prices there. The editor takes up to
 * `MAX_SOURCE_IDS` ids: a larger selection, also one gathered across pages, is not cut down, and
 * the item says why it is off.
 */
export function EditPricesBulkActionItem({
    kind,
    ids,
    limitMessage,
}: Readonly<EditPricesBulkActionItemProps>) {
    const canEdit = useCanEditInPriceEditor();
    const navigate = useNavigate();
    if (!canEdit) {
        return null;
    }
    return (
        <DataTableBulkActionItem
            label={<Trans>Edit prices</Trans>}
            icon={Table2Icon}
            disabled={ids.length > MAX_SOURCE_IDS}
            disabledReason={limitMessage}
            onClick={() => void navigate(priceEditorLink({ kind, ids }))}
        />
    );
}
