import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';
import { Trans, useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteCustomersDocument } from '../customers.graphql.js';

export const DeleteCustomersBulkAction: BulkActionComponent<any> = ({ selection, selectedRowIds, table }) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteCustomersDocument}
            entityName={t`Customers`}
            description={
                <Trans>Customers that other Stores also use might be removed from this Store only.</Trans>
            }
            requiredPermissions={['DeleteCustomer']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};
