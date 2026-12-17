import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteRolesDocument } from '../roles.graphql.js';

export const DeleteRolesBulkAction: BulkActionComponent<any> = ({ selection, selectedRowIds, table }) => {
    return (
        <DeleteBulkAction
            mutationDocument={deleteRolesDocument}
            entityName="roles"
            requiredPermissions={['DeleteRole']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};
