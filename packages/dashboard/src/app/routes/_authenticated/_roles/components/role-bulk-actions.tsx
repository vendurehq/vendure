import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';
import { Trans } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteRolesDocument } from '../roles.graphql.js';

export const DeleteRolesBulkAction: BulkActionComponent<any> = ({ selection, selectedRowIds, table }) => {
    return (
        <DeleteBulkAction
            mutationDocument={deleteRolesDocument}
            entityName="roles"
            description={
                <Trans>Each role is removed from every administrator and API key that has it.</Trans>
            }
            requiredPermissions={['DeleteRole']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};
