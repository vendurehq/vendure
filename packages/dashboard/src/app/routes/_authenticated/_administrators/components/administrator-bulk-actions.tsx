import { BulkActionComponent } from '@/vdb/framework/extension-api/types/index.js';
import { Trans } from '@lingui/react/macro';

import { DeleteBulkAction } from '../../../../common/delete-bulk-action.js';
import { deleteAdministratorsDocument } from '../administrators.graphql.js';

export const DeleteAdministratorsBulkAction: BulkActionComponent<any> = ({
    selection,
    selectedRowIds,
    table,
}) => {
    return (
        <DeleteBulkAction
            mutationDocument={deleteAdministratorsDocument}
            entityName="administrators"
            description={<Trans>API keys that a deleted administrator created keep working.</Trans>}
            requiredPermissions={['DeleteAdministrator']}
            selection={selection}
            selectedRowIds={selectedRowIds}
            table={table}
        />
    );
};
