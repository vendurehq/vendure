import { BulkActionComponent } from '@/vdb/framework/extension-api/types/data-table.js';
import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';

import { deletePaymentMethodsDocument } from '../payment-methods.graphql.js';

export const DeletePaymentMethodsBulkAction: BulkActionComponent<any> = ({
    selection,
    selectedRowIds,
    table,
}) => {
    return (
        <DeleteBulkAction
            mutationDocument={deletePaymentMethodsDocument}
            entityName="payment methods"
            requiredPermissions={['DeletePaymentMethod']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};
