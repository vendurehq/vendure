import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteShippingMethodsDocument } from '../shipping-methods.graphql.js';

export const DeleteShippingMethodsBulkAction: BulkActionComponent<any> = ({
    selection,
    selectedRowIds,
    table,
}) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteShippingMethodsDocument}
            entityName={t`shipping methods`}
            requiredPermissions={['DeleteShippingMethod']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};
