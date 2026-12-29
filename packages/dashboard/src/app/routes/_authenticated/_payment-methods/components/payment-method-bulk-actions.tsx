import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deletePaymentMethodsDocument } from '../payment-methods.graphql.js';

export const DeletePaymentMethodsBulkAction: BulkActionComponent<any> = ({
    selection,
    selectedRowIds,
    table,
}) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deletePaymentMethodsDocument}
            entityName={t`payment methods`}
            requiredPermissions={['DeletePaymentMethod']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};
