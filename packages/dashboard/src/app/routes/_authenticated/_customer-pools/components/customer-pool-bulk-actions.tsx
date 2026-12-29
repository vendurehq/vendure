import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';
import { useLingui } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteCustomerPoolDocument } from '../customer-pools.graphql.js';

export const DeleteCustomerPoolsBulkAction: BulkActionComponent<any> = ({ selection, table }) => {
    const { t } = useLingui();
    return (
        <DeleteBulkAction
            mutationDocument={deleteCustomerPoolDocument}
            deletesOne={true}
            entityName={t`Customer pools`}
            requiredPermissions={['DeleteCustomerPool']}
            selection={selection}
            table={table}
        />
    );
};
