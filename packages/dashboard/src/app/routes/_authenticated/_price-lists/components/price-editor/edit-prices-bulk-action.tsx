import { DataTableBulkActionItem } from '@/vdb/components/data-table/data-table-bulk-action-item.js';
import { Trans } from '@lingui/react/macro';
import { useNavigate } from '@tanstack/react-router';
import { Table2Icon } from 'lucide-react';
import { ReactNode } from 'react';

import { useLocalStoreSearch } from '../../../../../common/store-search-scope.js';
import { useCanEditInPriceEditor } from '../../hooks/use-can-edit-in-price-editor.js';
import { MAX_SOURCE_IDS, priceEditorLink } from '../../utils/price-editor-search.js';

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
 * the item says why it is off. A list in a page scope, such as the Store of its picker, opens the
 * editor in that Store, which can read its rows.
 */
export function EditPricesBulkActionItem({
    kind,
    ids,
    limitMessage,
}: Readonly<EditPricesBulkActionItemProps>) {
    const canEdit = useCanEditInPriceEditor();
    const navigate = useNavigate();
    const storeSearch = useLocalStoreSearch();
    if (!canEdit) {
        return null;
    }
    return (
        <DataTableBulkActionItem
            label={<Trans>Edit prices</Trans>}
            icon={Table2Icon}
            disabled={ids.length > MAX_SOURCE_IDS}
            disabledReason={limitMessage}
            onClick={() => void navigate(priceEditorLink({ kind, ids }, storeSearch?.store))}
        />
    );
}
