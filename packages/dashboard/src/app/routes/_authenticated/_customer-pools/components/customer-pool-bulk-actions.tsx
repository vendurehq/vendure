import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteCustomerPoolDocument } from '../customer-pools.graphql.js';

export const DeleteCustomerPoolsBulkAction: BulkActionComponent<any> = ({ selection, table }) => (
    <DeleteBulkAction
        mutationDocument={deleteCustomerPoolDocument}
        deletesOne={true}
        entityName="customer pools"
        requiredPermissions={['DeleteCustomerPool']}
        selection={selection}
        table={table}
    />
);
